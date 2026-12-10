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

    function showCharts({ incidents, taxonomy }) {
        const overview = page.hasAttribute('data-sa-overview');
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
        setupTypeTimeline(incidents, taxonomy);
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
