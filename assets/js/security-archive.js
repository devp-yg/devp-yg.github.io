(() => {
    'use strict';

    const page = document.querySelector('[data-sa-list], [data-sa-analytics], [data-sa-overview]');
    if (!page) return;

    const order = new Intl.Collator('ko', { numeric: true });
    const number = new Intl.NumberFormat('ko-KR');
    const normalize = (value) => value.normalize('NFKC').toLocaleLowerCase('ko');
    const primary = (incident) => incident.impactReports
        .filter(({ key }) => key === incident.primaryImpact)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
    const people = (incident) => {
        const report = primary(incident);
        return report?.unit === 'people' ? report.value : null;
    };
    const impactGroup = (count) => {
        if (count === null) return 'unknown';
        if (count < 10000) return 'small';
        return count < 1000000 ? 'medium' : 'large';
    };

    function addOptions(control, options) {
        for (const [value, label] of options) control.add(new Option(label, value));
    }

    function download(format, rows, kind, taxonomy) {
        const cell = (value) => {
            const text = String(value ?? '');
            const safe = /^[\s]*[=+\-@]|^[\t\r\n]/u.test(text) ? "'" + text : text;
            return '"' + safe.replaceAll('"', '""') + '"';
        };
        const csvFields = {
            incidents: ['id', 'slug', 'title', 'organization', 'industry', 'country', 'incidentTypes', 'occurredAt',
                'detectedAt', 'disclosedAt', 'status', 'impactValue', 'impactUnit', 'impactScope', 'impactCertainty',
                'impactSourceId', 'sourceIds', 'updatedAt', 'verificationStatus'],
            sources: ['id', 'title', 'publisher', 'author', 'publishedAt', 'sourceType', 'originalUrl', 'summary',
                'incidentIds', 'linkStatus', 'verifiedAt'],
        }[kind];
        const csvRows = rows.map((row) => {
            const report = kind === 'incidents' ? primary(row) : null;
            return {
                ...row,
                ...(kind === 'incidents' && {
                    industry: taxonomy.industries[row.industry],
                    incidentTypes: row.incidentTypes.map((type) => taxonomy.types[type]),
                    status: taxonomy.statuses[row.status],
                    impactValue: report?.value,
                    impactUnit: taxonomy.units[report?.unit],
                    impactScope: report?.scope,
                    impactCertainty: taxonomy.certainty[report?.certainty],
                    impactSourceId: report?.sourceId,
                }),
            };
        });
        const content = format === 'json' ? JSON.stringify(rows, null, 2)
            : '\uFEFF' + [csvFields.map(cell).join(','), ...csvRows.map((row) => csvFields
                .map((field) => cell(Array.isArray(row[field]) ? row[field].join(' | ') : row[field])).join(','))].join('\r\n');
        const url = URL.createObjectURL(new Blob([content], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'security-archive-' + kind + '.' + format;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function setupList(data) {
        const kind = page.dataset.saList;
        const isIncident = kind === 'incidents';
        const dateField = isIncident ? 'disclosedAt' : 'publishedAt';
        const taxonomy = data.taxonomy;
        const form = page.querySelector('form');
        const controls = Array.from(form.elements).filter((element) => element.name);
        const fields = Object.fromEntries(controls.map((element) => [element.name, element]));
        const nodes = new Map(Array.from(page.querySelectorAll('[data-record-id]'), (node) => [node.dataset.recordId, node]));
        const container = nodes.values().next().value?.parentNode;
        const incidentById = new Map(data.incidents.map((incident) => [incident.id, incident]));
        const records = data[kind].map((record) => ({
            record,
            search: normalize(isIncident ? [
                record.title, record.organization, record.summary, ...record.tags, ...record.exposedDataTypes,
                taxonomy.industries[record.industry], ...record.incidentTypes.map((type) => taxonomy.types[type]),
            ].join(' ') : [
                record.title, record.summary, record.publisher, ...record.keyFindings,
                ...record.incidentIds.map((id) => incidentById.get(id)?.title ?? ''),
            ].join(' ')),
            count: isIncident ? people(record) : null,
        }));
        const years = [...new Set(data[kind].map((record) => record[dateField].slice(0, 4)))].sort().reverse();
        addOptions(fields.year, years.map((year) => [year, year]));
        addOptions(fields.type, Object.entries(isIncident ? taxonomy.types : taxonomy.sourceTypes));
        if (isIncident) {
            addOptions(fields.industry, Object.entries(taxonomy.industries));
            addOptions(fields.status, Object.entries(taxonomy.statuses));
        } else {
            const publishers = [...new Set(data.sources.map(({ publisher }) => publisher))].sort(order.compare);
            addOptions(fields.publisher, publishers.map((name) => [name, name]));
        }

        let results = [];
        function render(updateUrl) {
            const query = Object.fromEntries(new FormData(form));
            const terms = normalize(query.q.trim()).split(/\s+/u).filter(Boolean);
            const byDate = (a, b) => b.record[dateField].localeCompare(a.record[dateField])
                || a.record.id.localeCompare(b.record.id);
            const matches = records.filter(({ record, search, count }) => {
                if (!terms.every((term) => search.includes(term))) return false;
                if (query.year && !record[dateField].startsWith(query.year)) return false;
                return isIncident
                    ? (!query.industry || record.industry === query.industry)
                        && (!query.type || record.incidentTypes.includes(query.type))
                        && (!query.status || record.status === query.status)
                        && (!query.impact || impactGroup(count) === query.impact)
                    : (!query.type || record.sourceType === query.type)
                        && (!query.publisher || record.publisher === query.publisher)
                        && (!query.from || record[dateField] >= query.from)
                        && (!query.to || record[dateField] <= query.to);
            });
            matches.sort((a, b) => {
                if (query.sort === 'impact') return (b.count ?? -1) - (a.count ?? -1) || byDate(a, b);
                return query.sort === 'oldest' ? byDate(b, a) : byDate(a, b);
            });
            results = matches.map(({ record }) => record);
            const visible = new Set(results.map(({ id }) => id));
            for (const [id, node] of nodes) node.hidden = !visible.has(id);
            for (const { id } of results) {
                const node = nodes.get(id);
                if (node) container.append(node);
            }
            page.querySelector('[data-results]').textContent = number.format(results.length) + (isIncident ? '건' : '개 자료');
            page.querySelector('[data-empty]').hidden = results.length > 0;
            if (updateUrl) {
                const url = new URL(location.href);
                for (const [key, value] of Object.entries(query)) {
                    if (value) url.searchParams.set(key, value);
                    else url.searchParams.delete(key);
                }
                history.replaceState(null, '', url);
            }
        }

        function restore() {
            const query = new URLSearchParams(location.search);
            for (const control of controls) {
                control.value = query.get(control.name) || '';
                if (control instanceof HTMLSelectElement && control.selectedIndex === -1) control.selectedIndex = 0;
            }
            render(false);
        }
        form.addEventListener('input', () => render(true));
        form.addEventListener('submit', (event) => { event.preventDefault(); render(true); });
        form.addEventListener('reset', () => setTimeout(() => render(true), 0));
        window.addEventListener('popstate', restore);
        for (const button of page.querySelectorAll('[data-download]')) {
            button.hidden = false;
            button.addEventListener('click', () => download(button.dataset.download, results, kind, taxonomy));
        }
        restore();
        form.hidden = false;
    }

    function chart(title, rows, format = number.format) {
        const card = document.createElement('section');
        card.className = 'sa-card sa-chart';
        const heading = document.createElement('h3');
        heading.textContent = title;
        card.append(heading);
        if (!rows.length) {
            const empty = document.createElement('p');
            empty.className = 'sa-note';
            empty.textContent = '집계에 필요한 데이터가 부족합니다.';
            card.append(empty);
            return card;
        }
        const list = document.createElement('ul');
        const body = document.createElement('div');
        body.className = 'sa-chart-body';
        if (rows.length > 10) {
            body.tabIndex = 0;
            body.setAttribute('role', 'region');
            body.setAttribute('aria-label', title);
        }
        const max = rows.reduce((largest, [, value]) => Math.max(largest, value), 1);
        for (const [label, value, href, valueLabel] of rows) {
            const item = document.createElement('li');
            item.className = 'sa-chart-row';
            const name = document.createElement(href ? 'a' : 'span');
            name.textContent = label;
            if (href) name.href = href;
            const amount = document.createElement('strong');
            amount.textContent = valueLabel ?? format(value);
            const meter = document.createElement('meter');
            meter.max = max;
            meter.value = value;
            meter.setAttribute('aria-hidden', 'true');
            item.append(name, amount, meter);
            list.append(item);
        }
        body.append(list);
        card.append(body);
        return card;
    }

    function grouped(values, labels = {}, chronological = false) {
        const counts = new Map();
        for (const value of values.filter(Boolean)) counts.set(value, (counts.get(value) ?? 0) + 1);
        return [...counts].sort((a, b) => chronological ? order.compare(b[0], a[0])
            : b[1] - a[1] || order.compare(a[0], b[0])).map(([value, count]) => [labels[value] ?? value, count]);
    }

    function setupTypeTimeline(incidents, taxonomy) {
        const root = page.querySelector('[data-sa-type-timeline]');
        if (!root) return;

        const dateField = root.querySelector('[data-sa-date-field]');
        const periodToggle = root.querySelector('[data-sa-period-toggle]');
        const status = root.querySelector('[data-sa-timeline-status]');
        const table = root.querySelector('[data-sa-heatmap]');
        const caption = table.querySelector('caption');
        const start = '2022-05-10';
        const lastDate = incidents.reduce((latest, incident) =>
            incident.disclosedAt > latest ? incident.disclosedAt : latest, start);
        const firstYear = Number(start.slice(0, 4));
        const lastYear = Number(lastDate.slice(0, 4));
        const periods = [];

        for (let year = firstYear; year <= lastYear; year += 1) {
            for (let quarter = 1; quarter <= 4; quarter += 1) {
                const firstQuarter = year === firstYear ? 2 : 1;
                const lastQuarter = year === lastYear ? Math.ceil(Number(lastDate.slice(5, 7)) / 3) : 4;
                if (quarter < firstQuarter || quarter > lastQuarter) continue;
                periods.push({
                    year,
                    quarter,
                    key: year + '-Q' + quarter,
                    start: year + '-' + String((quarter - 1) * 3 + 1).padStart(2, '0'),
                });
            }
        }

        function buildTable() {
            const annual = periodToggle.getAttribute('aria-pressed') === 'true';
            const field = dateField.value;
            const totals = new Map();
            const typeCounts = new Map();
            for (const period of periods) totals.set(period.key, 0);

            for (const incident of incidents) {
                const date = incident[field];
                if (!date || date < start) continue;
                const year = Number(date.slice(0, 4));
                const quarter = Math.ceil(Number(date.slice(5, 7)) / 3);
                const key = year + '-Q' + quarter;
                if (!totals.has(key)) continue;
                totals.set(key, totals.get(key) + 1);
                for (const type of new Set(incident.incidentTypes)) {
                    const counts = typeCounts.get(type) ?? new Map();
                    counts.set(key, (counts.get(key) ?? 0) + 1);
                    typeCounts.set(type, counts);
                }
            }

            const visiblePeriods = annual
                ? [...new Map(periods.map(period => [period.year, { year: period.year }])).values()]
                : periods;
            const valuesFor = (type) => visiblePeriods.map(period => {
                if (annual) {
                    return periods.filter(item => item.year === period.year)
                        .reduce((sum, item) => sum + (typeCounts.get(type)?.get(item.key) ?? 0), 0);
                }
                return typeCounts.get(type)?.get(period.key) ?? 0;
            });
            const types = [...typeCounts.keys()].sort((a, b) =>
                (taxonomy.types[b] ? countType(b) : 0) - (taxonomy.types[a] ? countType(a) : 0)
                || order.compare(taxonomy.types[a] ?? a, taxonomy.types[b] ?? b));

            function countType(type) {
                return [...typeCounts.get(type).values()].reduce((sum, count) => sum + count, 0);
            }

            const header = document.createElement('thead');
            const yearRow = header.insertRow();
            const typeHeading = document.createElement('th');
            typeHeading.scope = 'col';
            typeHeading.rowSpan = annual ? 1 : 2;
            typeHeading.dataset.rowLabel = '';
            typeHeading.textContent = '사고 유형';
            yearRow.append(typeHeading);
            for (const group of new Map(visiblePeriods.map(period => [period.year, visiblePeriods.filter(item => item.year === period.year)]))) {
                const heading = document.createElement('th');
                heading.scope = annual ? 'col' : 'colgroup';
                heading.colSpan = group[1].length;
                heading.textContent = group[0] + '년';
                yearRow.append(heading);
            }
            if (!annual) {
                const quarterRow = header.insertRow();
                for (const period of visiblePeriods) {
                    const heading = document.createElement('th');
                    heading.scope = 'col';
                    heading.textContent = period.quarter + '분기';
                    if (period.quarter === 1) heading.dataset.yearStart = '';
                    quarterRow.append(heading);
                }
            }

            const body = document.createElement('tbody');
            for (const type of types) {
                const row = body.insertRow();
                const heading = document.createElement('th');
                heading.scope = 'row';
                heading.dataset.rowLabel = '';
                heading.textContent = taxonomy.types[type] ?? type;
                row.append(heading);
                for (const [index, count] of valuesFor(type).entries()) {
                    const cell = row.insertCell();
                    if (!annual && visiblePeriods[index].quarter === 1) cell.dataset.yearStart = '';
                    cell.dataset.band = count === 0 ? 'zero' : count === 1 ? 'one'
                        : count < 5 ? 'some' : count < 10 ? 'several' : 'many';
                    cell.textContent = count === 0 ? '·' : number.format(count);
                }
            }

            table.replaceChildren(caption, header, body);
            caption.textContent = annual
                ? '가로축은 시간순 연도, 세로축은 사고 유형이며 칸의 숫자는 사건 수입니다.'
                : '가로축은 시간순 연도와 분기, 세로축은 사고 유형이며 칸의 숫자는 사건 수입니다.';
            periodToggle.textContent = annual ? '분기별 보기' : '연도별 보기';
            status.textContent = field === 'occurredAt'
                ? '발생일 확인 ' + number.format(incidents.filter(incident => incident.occurredAt).length)
                    + '건 / 수록 사건 ' + number.format(incidents.length) + '건'
                : '최초 공개일 기준 · 수록 사건 ' + number.format(incidents.length) + '건';
        }

        dateField.addEventListener('change', buildTable);
        periodToggle.addEventListener('click', () => {
            const annual = periodToggle.getAttribute('aria-pressed') !== 'true';
            periodToggle.setAttribute('aria-pressed', String(annual));
            buildTable();
        });
        buildTable();
    }

    const svgElement = (name, attributes = {}) => {
        const element = document.createElementNS('http://www.w3.org/2000/svg', name);
        for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
        return element;
    };

    function barChart(title, rows, suffix = '건') {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        if (!rows.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const rowHeight = 38;
        const width = 960;
        const labelWidth = 290;
        const valueWidth = 160;
        const barWidth = width - labelWidth - valueWidth - 24;
        const height = Math.max(220, rows.length * rowHeight + 24);
        const maximum = Math.max(1, ...rows.map(([, value]) => value));
        const svg = svgElement('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'sa-bar-svg' });
        const svgTitle = svgElement('title');
        svgTitle.textContent = title;
        svg.append(svgTitle);
        rows.forEach(([label, value, href, valueLabel], index) => {
            const y = index * rowHeight + 22;
            const text = svgElement('text', { x: 0, y, class: 'sa-bar-label' });
            const characters = Array.from(label);
            text.textContent = characters.length > 18 ? `${characters.slice(0, 17).join('')}…` : label;
            text.setAttribute('aria-label', label);
            if (href) {
                const link = svgElement('a', { href, target: '_self', 'aria-label': `${label} 상세 기록` });
                link.append(text);
                svg.append(link);
            } else {
                svg.append(text);
            }
            const bar = svgElement('rect', {
                x: labelWidth, y: y - 15, width: Math.max(2, barWidth * value / maximum), height: 20,
                rx: 2, class: 'sa-bar-mark',
            });
            const hint = svgElement('title');
            hint.textContent = `${label}: ${valueLabel ?? number.format(value) + suffix}`;
            bar.append(hint);
            svg.append(bar);
            const amount = svgElement('text', { x: width - valueWidth, y, class: 'sa-bar-value' });
            amount.textContent = valueLabel ?? number.format(value) + suffix;
            svg.append(amount);
        });
        section.append(svg);
        return section;
    }

    function paretoChart(title, rows) {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        if (!rows.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const rowHeight = 38, width = 860, labelWidth = 250, barWidth = 300;
        const lineStart = 585, lineWidth = 190, percentX = 800;
        const height = Math.max(220, rows.length * rowHeight + 24);
        const maximum = Math.max(1, ...rows.map(([, value]) => value));
        const total = rows.reduce((sum, [, value]) => sum + value, 0);
        const svg = svgElement('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'sa-bar-svg' });
        const lineHeading = svgElement('text', { x: lineStart + lineWidth / 2, y: 14, 'text-anchor': 'middle', class: 'sa-axis-label' });
        lineHeading.textContent = '누적 비율';
        svg.append(lineHeading);
        let cumulative = 0;
        const linePoints = [];
        rows.forEach(([label, value], index) => {
            const y = index * rowHeight + 22;
            const name = svgElement('text', { x: 0, y, class: 'sa-bar-label' });
            name.textContent = label.length > 30 ? `${label.slice(0, 29)}…` : label;
            const bar = svgElement('rect', { x: labelWidth, y: y - 15, width: Math.max(2, barWidth * value / maximum), height: 20, rx: 2, class: 'sa-bar-mark' });
            const hint = svgElement('title');
            hint.textContent = `${label}: ${number.format(value)}건`;
            bar.append(hint);
            const amount = svgElement('text', { x: labelWidth + Math.max(2, barWidth * value / maximum) + 6, y, class: 'sa-bar-value' });
            amount.textContent = number.format(value);
            svg.append(name, bar, amount);
            cumulative += value;
            linePoints.push([lineStart + lineWidth * cumulative / total, y - 5]);
            const percent = svgElement('text', { x: percentX, y, class: 'sa-bar-value' });
            percent.textContent = `${(cumulative / total * 100).toFixed(0)}%`;
            svg.append(percent);
        });
        svg.append(svgElement('polyline', { points: linePoints.map(([x, y]) => `${x},${y}`).join(' '), class: 'sa-pareto-mark' }));
        section.append(svg);
        const note = document.createElement('p');
        note.className = 'sa-note';
        note.textContent = `막대는 항목별 확인 건수, 선과 오른쪽 숫자는 누적 비율입니다. 분류가 확인된 ${number.format(total)}건 기준입니다.`;
        section.append(note);
        return section;
    }

    function lineChart(title, points, suffix = '건') {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        if (!points.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const width = 860;
        const height = 380;
        const left = 58;
        const right = 22;
        const top = 24;
        const bottom = 52;
        const plotWidth = width - left - right;
        const plotHeight = height - top - bottom;
        const maximum = Math.max(1, ...points.map(([, value]) => value));
        const svg = svgElement('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'sa-line-svg' });
        for (let tick = 0; tick <= 4; tick += 1) {
            const value = maximum * tick / 4;
            const y = top + plotHeight * (1 - tick / 4);
            svg.append(svgElement('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'sa-chart-gridline' }));
            const label = svgElement('text', { x: left - 9, y: y + 4, 'text-anchor': 'end', class: 'sa-axis-label' });
            label.textContent = number.format(Math.round(value));
            svg.append(label);
        }
        const coords = points.map(([label, value], index) => ({
            label, value,
            x: left + (points.length === 1 ? plotWidth / 2 : plotWidth * index / (points.length - 1)),
            y: top + plotHeight * (1 - value / maximum),
        }));
        svg.append(svgElement('polyline', { points: coords.map(point => `${point.x},${point.y}`).join(' '), class: 'sa-line-mark' }));
        coords.forEach((point, index) => {
            const dot = svgElement('circle', { cx: point.x, cy: point.y, r: 4, class: 'sa-line-dot' });
            const hint = svgElement('title');
            hint.textContent = `${point.label}: ${number.format(point.value)}${suffix}`;
            dot.append(hint);
            svg.append(dot);
            if (index === 0 || index === coords.length - 1 || index % Math.ceil(coords.length / 8) === 0) {
                const label = svgElement('text', { x: point.x, y: height - 15, 'text-anchor': 'middle', class: 'sa-axis-label' });
                label.textContent = point.label;
                svg.append(label);
            }
        });
        section.append(svg);
        const note = document.createElement('p');
        note.className = 'sa-note';
        note.textContent = `월별 수록 사건 수 · 날짜 미확인 사건 제외 · 단위 ${suffix}`;
        section.append(note);
        return section;
    }

    function stackedChart(title, years, series) {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        if (!years.length || !series.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const width = 860, height = 390, left = 58, right = 22, top = 24, bottom = 58;
        const plotWidth = width - left - right, plotHeight = height - top - bottom;
        const totals = years.map(year => series.reduce((sum, item) => sum + (item.values.get(year) ?? 0), 0));
        const maximum = Math.max(1, ...totals);
        const colors = ['#893d2e', '#b36143', '#ce8b5f', '#d6ae80', '#968a76', '#cbc4b8'];
        const svg = svgElement('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'sa-line-svg' });
        for (let tick = 0; tick <= 4; tick += 1) {
            const y = top + plotHeight * (1 - tick / 4);
            const label = svgElement('text', { x: left - 9, y: y + 4, 'text-anchor': 'end', class: 'sa-axis-label' });
            label.textContent = number.format(Math.round(maximum * tick / 4));
            svg.append(svgElement('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'sa-chart-gridline' }), label);
        }
        const step = plotWidth / years.length;
        const barWidth = Math.max(8, step * .62);
        years.forEach((year, index) => {
            let cumulative = 0;
            series.forEach((item, seriesIndex) => {
                const count = item.values.get(year) ?? 0;
                if (!count) return;
                const y = top + plotHeight * (1 - (cumulative + count) / maximum);
                const h = plotHeight * count / maximum;
                const rect = svgElement('rect', { x: left + step * index + (step - barWidth) / 2, y, width: barWidth, height: h, fill: colors[seriesIndex % colors.length] });
                const hint = svgElement('title');
                hint.textContent = `${year}년 · ${item.label}: ${number.format(count)}건`;
                rect.append(hint);
                svg.append(rect);
                cumulative += count;
            });
            const label = svgElement('text', { x: left + step * index + step / 2, y: height - 24, 'text-anchor': 'middle', class: 'sa-axis-label' });
            label.textContent = year;
            svg.append(label);
        });
        section.append(svg);
        const legend = document.createElement('ul');
        legend.className = 'sa-chart-legend';
        series.forEach((item, index) => {
            const entry = document.createElement('li');
            const swatch = document.createElement('span');
            swatch.style.backgroundColor = colors[index % colors.length];
            swatch.setAttribute('aria-hidden', 'true');
            entry.append(swatch, document.createTextNode(item.label));
            legend.append(entry);
        });
        section.append(legend);
        const note = document.createElement('p');
        note.className = 'sa-note';
        note.textContent = '공개 연도 기준 · 한 사건이 여러 유형에 포함될 수 있습니다. 상위 유형 5개와 나머지를 합쳐 표시합니다.';
        section.append(note);
        return section;
    }

    function donutChart(title, rows) {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        if (!rows.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const total = rows.reduce((sum, row) => sum + row[1], 0);
        const colors = ['#893d2e', '#b36143', '#ce8b5f', '#d6ae80', '#968a76', '#cbc4b8'];
        const svg = svgElement('svg', { viewBox: '0 0 360 260', role: 'img', 'aria-label': title, class: 'sa-donut-svg' });
        const radius = 82, circumference = 2 * Math.PI * radius;
        let offset = 0;
        rows.forEach((row, index) => {
            const portion = row[1] / total;
            const circle = svgElement('circle', {
                cx: 130, cy: 130, r: radius, fill: 'none', stroke: colors[index % colors.length],
                'stroke-width': 38, 'stroke-dasharray': `${portion * circumference} ${circumference}`,
                'stroke-dashoffset': -offset, transform: 'rotate(-90 130 130)',
            });
            const hint = svgElement('title');
            hint.textContent = `${row[0]}: ${number.format(row[1])}건 (${(portion * 100).toFixed(1)}%)`;
            circle.append(hint);
            svg.append(circle);
            offset += portion * circumference;
        });
        const center = svgElement('text', { x: 130, y: 126, 'text-anchor': 'middle', class: 'sa-donut-total' });
        center.textContent = number.format(total);
        const centerLabel = svgElement('text', { x: 130, y: 148, 'text-anchor': 'middle', class: 'sa-axis-label' });
        centerLabel.textContent = '사건';
        svg.append(center, centerLabel);
        section.append(svg);
        const legend = document.createElement('ul');
        legend.className = 'sa-chart-legend sa-chart-legend-donut';
        rows.forEach((row, index) => {
            const entry = document.createElement('li');
            const swatch = document.createElement('span');
            swatch.style.backgroundColor = colors[index % colors.length];
            swatch.setAttribute('aria-hidden', 'true');
            entry.append(swatch, document.createTextNode(`${row[0]} · ${number.format(row[1])}건 (${(row[1] / total * 100).toFixed(1)}%)`));
            legend.append(entry);
        });
        section.append(legend);
        const note = document.createElement('p');
        note.className = 'sa-note';
        note.textContent = '상위 산업 5개와 나머지를 합쳐 표시합니다.';
        section.append(note);
        return section;
    }

    function scatterChart(title, incidents, linkFor) {
        const section = document.createElement('section');
        section.className = 'sa-chart sa-chart-detail';
        const heading = document.createElement('h3');
        heading.textContent = title;
        section.append(heading);
        const points = incidents.filter(incident => people(incident) > 0 && incident.disclosedAt);
        if (!points.length) {
            const note = document.createElement('p');
            note.className = 'sa-note';
            note.textContent = '집계에 필요한 데이터가 아직 없습니다.';
            section.append(note);
            return section;
        }
        const width = 860, height = 390, left = 74, right = 28, top = 26, bottom = 58;
        const plotWidth = width - left - right, plotHeight = height - top - bottom;
        const years = points.map(incident => Number(incident.disclosedAt.slice(0, 4)));
        const minYear = Math.min(...years), maxYear = Math.max(...years);
        const maxLog = Math.max(6, ...points.map(incident => Math.log10(people(incident))));
        const svg = svgElement('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'sa-line-svg' });
        [1, 10, 100, 1000, 10000, 100000, 1000000].filter(value => Math.log10(value) <= maxLog).forEach(value => {
            const y = top + plotHeight * (1 - Math.log10(value) / maxLog);
            svg.append(svgElement('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'sa-chart-gridline' }));
            const label = svgElement('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', class: 'sa-axis-label' });
            label.textContent = number.format(value);
            svg.append(label);
        });
        for (let year = minYear; year <= maxYear; year += 1) {
            const x = left + plotWidth * (maxYear === minYear ? .5 : (year - minYear) / (maxYear - minYear));
            const label = svgElement('text', { x, y: height - 24, 'text-anchor': 'middle', class: 'sa-axis-label' });
            label.textContent = String(year);
            svg.append(svgElement('line', { x1: x, x2: x, y1: top, y2: top + plotHeight, class: 'sa-chart-gridline' }), label);
        }
        points.forEach(incident => {
            const x = left + plotWidth * (maxYear === minYear ? .5 : (Number(incident.disclosedAt.slice(0, 4)) - minYear) / (maxYear - minYear));
            const y = top + plotHeight * (1 - Math.log10(people(incident)) / maxLog);
            const dot = svgElement('a', { href: linkFor(incident), target: '_self' });
            dot.append(svgElement('circle', { cx: x, cy: y, r: 5, class: 'sa-scatter-dot' }));
            const hint = svgElement('title');
            hint.textContent = `${incident.organization} · ${incident.title}: ${number.format(people(incident))}명`;
            dot.append(hint);
            svg.append(dot);
        });
        section.append(svg);
        const note = document.createElement('p');
        note.className = 'sa-note';
        note.textContent = `최초 공개 연도와 대표 피해 인원 비교 · 피해 인원 단위가 확인된 사건 ${number.format(points.length)}건 · 세로축 로그 눈금`;
        section.append(note);
        return section;
    }

    function setupAnalyticsExplorer({ incidents, taxonomy }) {
        const root = page.querySelector('[data-sa-chart-menu]');
        const viewer = page.querySelector('[data-sa-chart-viewer]');
        const timeline = page.querySelector('[data-sa-type-timeline]');
        if (!root || !viewer) return;
        const incidentBase = new URL('incidents/', new URL('.', new URL(page.dataset.url, location.href)));
        const linkFor = (incident) => new URL(incident.slug + '/', incidentBase).href;
        const groupedRows = (values, labels = {}) => grouped(values, labels).map(([label, count]) => [label, count]);
        const monthCounts = new Map();
        for (const incident of incidents) {
            if (incident.disclosedAt) {
                const month = incident.disclosedAt.slice(0, 7);
                monthCounts.set(month, (monthCounts.get(month) ?? 0) + 1);
            }
        }
        const monthKeys = [...monthCounts.keys()].sort(order.compare);
        const monthly = [];
        if (monthKeys.length) {
            const first = monthKeys[0].split('-').map(Number);
            const last = monthKeys.at(-1).split('-').map(Number);
            const cursor = new Date(Date.UTC(first[0], first[1] - 1, 1));
            const end = Date.UTC(last[0], last[1] - 1, 1);
            while (cursor.getTime() <= end) {
                const month = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
                monthly.push([month, monthCounts.get(month) ?? 0]);
                cursor.setUTCMonth(cursor.getUTCMonth() + 1);
            }
        }
        const yearSet = [...new Set(incidents.map(incident => incident.disclosedAt?.slice(0, 4)).filter(Boolean))].sort(order.compare);
        const typeTotals = grouped(incidents.flatMap(incident => incident.incidentTypes)).slice(0, 5).map(([key]) => key);
        const otherTypes = incidents.flatMap(incident => incident.incidentTypes).filter(key => !typeTotals.includes(key));
        const typeSeries = [...typeTotals.map(key => ({
            label: taxonomy.types[key] ?? key,
            values: new Map(yearSet.map(year => [year, incidents.filter(incident => incident.disclosedAt?.startsWith(year) && incident.incidentTypes.includes(key)).length])),
        }))];
        if (otherTypes.length) typeSeries.push({
            label: '그 외 유형',
            values: new Map(yearSet.map(year => [year, incidents.filter(incident => incident.disclosedAt?.startsWith(year)).reduce((sum, incident) => sum + incident.incidentTypes.filter(key => !typeTotals.includes(key)).length, 0)])),
        });
        const peopleIncidents = incidents.filter(incident => people(incident) !== null)
            .sort((a, b) => people(b) - people(a));
        const impactRows = peopleIncidents.slice(0, 12).map(incident => [
            `${incident.organization} · ${incident.title}`,
            people(incident), linkFor(incident), `${number.format(people(incident))}명`,
        ]);
        const penaltyRows = incidents.flatMap(incident => incident.penaltyReports.map(report => [
            `${incident.organization} · ${report.publisher} (${report.date})`, report.amount,
            linkFor(incident), `${number.format(report.amount)}원`,
        ])).sort((a, b) => b[1] - a[1]).slice(0, 12);
        const dateDelayRows = (start, end) => incidents.filter(incident => incident[start] && incident[end] && incident[start] <= incident[end])
            .map(incident => [incident.title, (Date.parse(incident[end]) - Date.parse(incident[start])) / 86400000, linkFor(incident)])
            .sort((a, b) => b[1] - a[1]).slice(0, 12)
            .map(([label, value, href]) => [label, value, href, `${number.format(value)}일`]);
        const delayDistribution = (start, end) => {
            const buckets = [['1일 이내', 0], ['2–7일', 0], ['8–30일', 0], ['31–90일', 0], ['91–365일', 0], ['1년 초과', 0]];
            incidents.filter(incident => incident[start] && incident[end] && incident[start] <= incident[end]).forEach(incident => {
                const days = (Date.parse(incident[end]) - Date.parse(incident[start])) / 86400000;
                const index = days <= 1 ? 0 : days <= 7 ? 1 : days <= 30 ? 2 : days <= 90 ? 3 : days <= 365 ? 4 : 5;
                buckets[index][1] += 1;
            });
            return buckets.filter(([, count]) => count > 0);
        };
        const industries = grouped(incidents.map(incident => incident.industry), taxonomy.industries);
        const industryTop = industries.slice(0, 5);
        if (industries.length > 5) industryTop.push(['그 외 산업', industries.slice(5).reduce((sum, [, count]) => sum + count, 0)]);
        const chartItems = [
            { title: '분기별 사고 유형 히트맵', render: () => timeline },
            { title: '월별 최초 공개 추이', render: () => lineChart('월별 최초 공개 추이', monthly, '건') },
            { title: '연도별 유형 누적 막대', render: () => stackedChart('연도별 사고 유형 누적 건수', yearSet, typeSeries) },
            { title: '산업별 사고 분포', render: () => barChart('산업별 사고 분포', groupedRows(incidents.map(({ industry }) => industry), taxonomy.industries)) },
            { title: '산업 구성 도넛 그래프', render: () => donutChart('산업 구성 비율', industryTop) },
            { title: '피해 인원 산포도', render: () => scatterChart('피해 인원과 최초 공개 연도', incidents, linkFor) },
            { title: '사고 유형별 발생 건수', render: () => barChart('사고 유형별 발생 건수 · 중복 집계', groupedRows(incidents.flatMap(({ incidentTypes }) => incidentTypes), taxonomy.types)) },
            { title: '공격 경로 파레토', render: () => paretoChart('공격 경로 파레토 · 확인 사례', groupedRows(incidents.map(({ vectorCategory }) => vectorCategory))) },
            { title: '근본 원인 파레토', render: () => paretoChart('근본 원인 파레토 · 확인 사례', groupedRows(incidents.map(({ causeCategory }) => causeCategory))) },
            { title: '유출 정보 유형', render: () => barChart('유출 정보 유형 · 한 사건에 여러 항목 포함 가능', groupedRows(incidents.flatMap(({ exposedDataTypes }) => exposedDataTypes))) },
            { title: '피해 인원 상위 사건', render: () => barChart('피해 인원 상위 사건 · 대표 수치', impactRows, '명') },
            { title: '발생부터 인지까지 분포', render: () => barChart('발생부터 인지까지 걸린 기간 분포', delayDistribution('occurredAt', 'detectedAt'), '건') },
            { title: '인지부터 공개까지 분포', render: () => barChart('인지부터 공개까지 걸린 기간 분포', delayDistribution('detectedAt', 'disclosedAt'), '건') },
            { title: '인지 지연이 긴 사례', render: () => barChart('발생부터 인지까지 걸린 기간 · 확인된 사례', dateDelayRows('occurredAt', 'detectedAt'), '일') },
            { title: '과징금 상위 사례', render: () => barChart('의결 과징금 상위 사례 · 처분 내역 기준', penaltyRows, '원') },
            { title: '조사 상태', render: () => barChart('조사 상태별 사건 수', groupedRows(incidents.map(({ status }) => status), taxonomy.statuses)) },
        ];
        chartItems.forEach((item, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sa-chart-choice';
            button.textContent = `${String(index + 1).padStart(2, '0')} · ${item.title}`;
            button.setAttribute('aria-pressed', String(index === 0));
            button.addEventListener('click', () => {
                for (const choice of root.querySelectorAll('button')) choice.setAttribute('aria-pressed', String(choice === button));
                const view = item.render();
                if (view) viewer.replaceChildren(view);
            });
            root.append(button);
        });
        setupTypeTimeline(incidents, taxonomy);
    }

    function showCharts({ incidents, taxonomy }) {
        const overview = page.hasAttribute('data-sa-overview');
        if (!overview) {
            setupAnalyticsExplorer({ incidents, taxonomy });
            return;
        }
        const full = page.querySelector('[data-charts]');
        const comparePeople = incidents.filter((incident) => people(incident) !== null)
            .sort((a, b) => people(b) - people(a));
        const incidentBase = new URL('incidents/', new URL('.', new URL(page.dataset.url, location.href)));
        const ranked = (set) => set.slice(0, 8).map((incident) => {
            const report = primary(incident);
            const label = (report.approximate ? '약 ' : '') + number.format(report.value) + '명'
                + (report.certainty === 'provisional' ? ' · 잠정' : '');
            return [incident.title + ' (' + report.scope + ')', report.value, new URL(incident.slug + '/', incidentBase), label];
        });
        const byMonth = (field) => grouped(incidents.map((incident) => incident[field]?.slice(0, 7)), {}, true);
        full.append(
            chart('연도별 최초 공개', grouped(incidents.map(({ disclosedAt }) => disclosedAt.slice(0, 4)), {}, true)),
            chart('월별 최초 공개', byMonth('disclosedAt')),
            chart('월별 발생 · 날짜 확인 건', byMonth('occurredAt')),
            chart('산업별 분포', grouped(incidents.map(({ industry }) => industry), taxonomy.industries)),
            chart('사고 유형 분포 · 중복 집계', grouped(incidents.flatMap(({ incidentTypes }) => incidentTypes), taxonomy.types)),
            chart('피해 인원 주요 사건', ranked(comparePeople)),
        );
        if (overview) {
            const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
            const cutoff = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10);
            page.querySelector('[data-kpi="year"]').textContent = number.format(incidents
                .filter(({ createdAt }) => createdAt <= today && createdAt.slice(0, 4) === today.slice(0, 4)).length);
            page.querySelector('[data-kpi="recent"]').textContent = number.format(incidents
                .filter(({ createdAt }) => createdAt >= cutoff && createdAt <= today).length);
            return;
        }
        const yearlyImpact = new Map();
        for (const incident of comparePeople) {
            const year = incident.disclosedAt.slice(0, 4);
            yearlyImpact.set(year, (yearlyImpact.get(year) ?? 0) + people(incident));
        }
        const delays = (start, end) => incidents.filter((incident) => incident[start] && incident[end] && incident[start] <= incident[end])
            .map((incident) => [incident.title, (Date.parse(incident[end]) - Date.parse(incident[start])) / 86400000])
            .sort((a, b) => b[1] - a[1]);
        const penalties = incidents.flatMap((incident) => incident.penaltyReports.map((report) => [
            incident.organization + ' · ' + report.publisher + ' (' + report.date + ')',
            report.amount, new URL(incident.slug + '/', incidentBase),
        ])).sort((a, b) => b[1] - a[1]);
        full.append(
            chart('공개 연도별 대표 피해 인원 합계 · 중복 가능', [...yearlyImpact].sort((a, b) => order.compare(b[0], a[0])), (value) => number.format(value) + '명'),
            chart('개인정보 유출 사건 비교', ranked(comparePeople.filter(({ incidentTypes }) => incidentTypes.includes('privacy')))),
            chart('공격 경로 · 확인 사례', grouped(incidents.map(({ vectorCategory }) => vectorCategory))),
            chart('근본 원인 · 확인 사례', grouped(incidents.map(({ causeCategory }) => causeCategory))),
            chart('유출 정보 유형 · 중복 집계', grouped(incidents.flatMap(({ exposedDataTypes }) => exposedDataTypes))),
            chart('발생부터 인지까지', delays('occurredAt', 'detectedAt'), (value) => value + '일'),
            chart('인지부터 공개까지', delays('detectedAt', 'disclosedAt'), (value) => value + '일'),
            chart('의결 과징금 · 별도 위반 포함 여부는 상세 참조', penalties, (value) => number.format(value) + '원'),
            chart('조사 상태', grouped(incidents.map(({ status }) => status), taxonomy.statuses)),
        );
    }

    fetch(page.dataset.url)
        .then((response) => {
            if (!response.ok) throw new Error('Archive HTTP ' + response.status);
            return response.json();
        })
        .then((data) => page.dataset.saList ? setupList(data) : showCharts(data))
        .catch((error) => {
            const message = document.createElement('p');
            message.className = 'sa-empty';
            message.textContent = '검색·통계 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
            page.prepend(message);
            console.error(error);
        });
})();
