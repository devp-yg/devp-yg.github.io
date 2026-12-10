#!/usr/bin/env python3
"""Validate public archive data and synchronize Jekyll detail routes."""

import argparse
from datetime import date
from decimal import Decimal
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import parse_qsl, unquote, urlencode, urljoin, urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "_data/security_archive"
PAGES = ROOT / "pages/security-archive"
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
SENSITIVE = re.compile(r"\b\d{6}-[1-8]\d{6}\b|\b(?:01[016789]-\d{3,4}-\d{4})\b|"
                       r"-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|AKIA)[A-Za-z0-9]{16,}\b")
SOURCE_REQUIRED = ("id title publisher publishedAt collectedAt updatedAt originalUrl canonicalUrl sourceType "
                   "summary keyFindings evidence reliability linkStatus verifiedAt").split()
SOURCE_OPTIONAL = "author archivedFile archivedUrl sha256 license".split()
INCIDENT_REQUIRED = ("id slug title organization industry country incidentTypes severity status disclosedAt "
                     "exposedDataTypes summary impactReports timeline sourceIds tags createdAt updatedAt "
                     "verificationStatus recordType fieldSources lessons penaltyReports").split()
INCIDENT_OPTIONAL = ("occurredAt detectedAt resolvedAt affectedPeople affectedRecords leakedDataSize "
                     "financialDamage serviceDisruption secondaryImpact attackVector attackMethod rootCause "
                     "affectedSystems vulnerabilities threatActor technicalAnalysis responses remediation penalties "
                     "primaryImpact vectorCategory causeCategory").split()


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))


def parse_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError(f"invalid ISO date {value!r}")
    return date.fromisoformat(value)


def public_url(url):
    parts = urlsplit(url)
    return parts.scheme == "https" and bool(parts.hostname) and not (
        parts.username or parts.password or parts.hostname in {"localhost", "127.0.0.1"}
    )


def canonical_url(url):
    parts = urlsplit(url)
    host = parts.netloc.lower()
    path = parts.path.rstrip("/") or "/"
    query = [(key, value) for key, value in parse_qsl(parts.query) if not
             key.lower().startswith(("utm_", "pwise", "srch")) and key not in {
                 "pageIndex", "curPage", "section", "mCode", "reply", "gubun", "call_from",
             }]
    if host in {"m.korea.kr", "www.korea.kr"} and any(key == "newsId" for key, _ in query):
        host, path = "www.korea.kr", "/"
        query = [(key, value) for key, value in query if key == "newsId"]
    if host == "www.yna.co.kr" and path.startswith("/amp/"):
        path = path.removeprefix("/amp")
    return urlunsplit(("https", host, path, urlencode(sorted(query)), ""))


def has_text(value):
    return isinstance(value, str) and bool(value.strip())


def is_number(value):
    return type(value) in (int, float) and Decimal(str(value)).is_finite() and value >= 0


def valid_fields(row, required, optional):
    return set(required) <= row.keys() <= set(required + optional) and all(row[key] is not None for key in required)


def validate(incidents, sources, timelines, taxonomy):
    errors = []
    def check(ok, context, message):
        if not ok:
            errors.append(f"{context}: {message}")

    def names(values, context, field, allowed=None):
        ok = isinstance(values, list) and all(has_text(item) for item in values)
        check(ok and len(set(values)) == len(values) and (allowed is None or set(values) <= set(allowed)), context,
              f"{field} must contain unique valid values")
        return values if ok else []

    def day(value, context, field):
        try:
            return parse_date(value)
        except (ValueError, TypeError) as error:
            check(False, context, f"{field}: {error}")
            return date.min

    for label, rows in (("incident", incidents), ("source", sources)):
        identifiers = [row.get("id") for row in rows]
        check(len(identifiers) == len(set(identifiers)), label, "duplicate IDs")
        for identifier in identifiers:
            check(bool(ID.fullmatch(identifier or "")), label, f"invalid ID {identifier!r}")

    by_source = {row["id"]: row for row in sources}
    by_incident = {row["id"]: row for row in incidents}
    check(set(timelines) == set(by_incident), "timelines", "each incident must have its timeline")
    urls, slugs, fingerprints, event_ids = set(), set(), set(), set()
    for source in sources:
        key = source["id"]
        check(valid_fields(source, SOURCE_REQUIRED, SOURCE_OPTIONAL + ["incidentIds", "alternateUrl"]),
              key, "missing or unknown source fields")
        for field in ("title", "publisher", "summary", "reliability"):
            check(has_text(source.get(field)), key, f"{field} must be text")
        for field in ("keyFindings", "evidence"):
            check(bool(names(source.get(field), key, field)), key, f"{field} must not be empty")
        check(source.get("sourceType") in taxonomy["sourceTypes"], key, "unknown source type")
        linked = names(source.get("incidentIds"), key, "incidentIds", by_incident)
        check(bool(linked) and all(key in by_incident.get(i, {}).get("sourceIds", []) for i in linked), key,
              "incident reference is missing or asymmetric")
        for field in ("originalUrl", "canonicalUrl", "archivedUrl", "alternateUrl"):
            url = source.get(field)
            if url or field in ("originalUrl", "canonicalUrl"):
                check(bool(url) and public_url(url), key, f"{field} must be a public HTTPS URL")
        url = canonical_url(source["canonicalUrl"])
        check(url not in urls and url == canonical_url(source["originalUrl"]), key, "duplicate or inconsistent canonical URL")
        urls.add(url)
        published, collected, verified, updated = [day(source.get(field), key, field) for field in
                                                  ("publishedAt", "collectedAt", "verifiedAt", "updatedAt")]
        check(published <= collected <= verified <= updated, key, "invalid source date order")
        check(source.get("linkStatus") in {"available", "restricted", "unavailable", "unchecked"}, key, "unknown link status")
        if source.get("archivedFile"):
            archived = (ROOT / source["archivedFile"].lstrip("/")).resolve()
            allowed = (ROOT / "security-archive/documents").resolve()
            check(archived.is_relative_to(allowed) and archived.is_file(), key, "invalid preservation path")
            if archived.is_relative_to(allowed) and archived.is_file():
                check(has_text(source.get("license")) and sha256(archived.read_bytes()).hexdigest() == source.get("sha256"),
                      key, "preservation license or SHA-256 missing/invalid")
        else:
            check(not source.get("sha256"), key, "checksum requires a preserved file")
        check(not SENSITIVE.search(json.dumps(source, ensure_ascii=False)), key, "potential sensitive identifier")

    for row in incidents:
        key = row["id"]
        check(valid_fields(row, INCIDENT_REQUIRED, INCIDENT_OPTIONAL), key, "missing or unknown incident fields")
        for field in ("title", "organization", "country", "summary", "lessons"):
            check(has_text(row.get(field)), key, f"{field} must be text")
        slug = row.get("slug", "")
        check(bool(ID.fullmatch(slug)) and slug not in slugs, key, "invalid or duplicate slug")
        slugs.add(slug)
        fingerprint = tuple(re.sub(r"[\W_]+", "", row[field].casefold()) for field in ("organization", "title"))
        check(fingerprint not in fingerprints, key, "possible duplicate incident")
        fingerprints.add(fingerprint)
        check(row.get("recordType") == "incident", key, "only confirmed incident activity belongs in the public data")
        for field, allowed in [("industry", "industries"), ("status", "statuses"), ("verificationStatus", "verification")]:
            check(row.get(field) in taxonomy[allowed], key, f"unknown {field}")
        check(bool(names(row.get("incidentTypes"), key, "incidentTypes", taxonomy["types"])), key, "incidentTypes must not be empty")
        for field in ("tags", "exposedDataTypes"):
            names(row.get(field), key, field)
        severity = row.get("severity", {})
        check(has_text(severity.get("level")) and has_text(severity.get("reason")), key, "severity needs a rationale")
        ids = set(names(row["sourceIds"], key, "sourceIds", by_source))
        check(bool(ids) and all(key in by_source.get(s, {}).get("incidentIds", []) for s in ids), key,
              "source reference is missing or asymmetric")
        check(row.get("timeline") == key and bool(timelines.get(key)), key, "missing timeline")
        for field in ("occurredAt", "detectedAt", "disclosedAt", "resolvedAt", "createdAt", "updatedAt"):
            if row.get(field) is not None:
                day(row[field], key, field)
        check(row["disclosedAt"] <= row["createdAt"] <= row["updatedAt"], key, "invalid registration dates")
        for field in {"summary", *taxonomy["facts"]}:
            if row.get(field):
                check(bool(names(row["fieldSources"].get(field), key, f"{field} evidence", ids)), key,
                      f"missing evidence for {field}")
        check(set(row["fieldSources"]) <= {"summary", *taxonomy["facts"]}, key, "unknown cited field")
        for field, reference in (("vectorCategory", "attackVector"), ("causeCategory", "rootCause")):
            check(not row.get(field) or bool(row.get(reference)), key, f"{field} requires a cited {reference}")

        by_metric = {}
        for report in sorted(row["impactReports"], key=lambda item: item["date"]):
            day(report["date"], key, "report.date")
            previous = by_metric.get(report["key"])
            value, unit = report["value"], report["unit"]
            check(is_number(value) and unit in taxonomy["units"] and (unit == "GB" or int(value) == value),
                  key, "invalid measurement or unit")
            check(has_text(report["publisher"]) and has_text(report["scope"]) and type(report["approximate"]) is bool
                  and report["certainty"] in taxonomy["certainty"] and report["sourceId"] in ids,
                  key, "invalid measurement scope, certainty, publisher or evidence")
            if previous and is_number(value) and is_number(previous["value"]):
                expected = Decimal(str(value)) - Decimal(str(previous["value"]))
                check(previous["unit"] == unit and previous["date"] < report["date"] and report["difference"] is not None
                      and Decimal(str(report["difference"])) == expected, key, "invalid measurement change")
            else:
                check(report["difference"] is None, key, "first measurement has no difference")
            by_metric[report["key"]] = report
        primary = by_metric.get(row.get("primaryImpact"))
        check(row.get("primaryImpact") is None or primary is not None, key, "unknown primary measurement")
        for field, unit in (("affectedPeople", "people"), ("affectedRecords", "records"), ("leakedDataSize", "GB")):
            check(row.get(field) is None or any(value["unit"] == unit and value["value"] == row[field]
                  for value in by_metric.values()), key, f"{field} has no corresponding measurement")
        for penalty in row["penaltyReports"]:
            day(penalty["date"], key, "penalty.date")
            check(is_number(penalty["amount"]) and type(penalty["amount"]) is int and penalty["sourceId"] in ids
                  and has_text(penalty["scope"]) and has_text(penalty["publisher"]), key, "invalid penalty")
        for event in timelines.get(key, []):
            day(event["date"], key, "event.date")
            event_id = event["id"]
            check(ID.fullmatch(event_id) and event_id not in event_ids and has_text(event["title"])
                  and has_text(event["description"]) and bool(names(event["sourceIds"], key, f"{event_id} evidence", ids)),
                  key, "invalid timeline event")
            event_ids.add(event_id)
            check(not SENSITIVE.search(json.dumps(event, ensure_ascii=False)), key, "potential sensitive identifier in timeline")
        check(not SENSITIVE.search(json.dumps(row, ensure_ascii=False)), key, "potential sensitive identifier")
    if errors:
        raise ValueError("\n".join(errors))


def synchronize_routes(incidents, sources, write):
    for group, records, layout in (("incidents", incidents, "security-incident"), ("sources", sources, "security-source")):
        folder = PAGES / group
        if write:
            folder.mkdir(exist_ok=True)
        expected = set()
        for row in records:
            slug = row.get("slug", row["id"])
            expected.add(slug + ".html")
            path = folder / (slug + ".html")
            title = json.dumps(row["title"], ensure_ascii=False)
            meta_title = json.dumps(row["title"] + " | 대한민국 사이버 보안 사고 아카이브", ensure_ascii=False)
            description = json.dumps(row["summary"], ensure_ascii=False)
            content = (f"---\nlayout: {layout}\narchive_section: {group}\nrecord_id: {row['id']}\n"
                       f"permalink: /security-archive/{group}/{slug}/\n"
                       f"title: {meta_title}\nheading: {title}\ndescription: {description}\n---\n")
            if write:
                path.write_text(content, encoding="utf-8")
            elif not path.is_file() or path.read_text(encoding="utf-8") != content:
                raise ValueError(f"missing or stale route {path.relative_to(ROOT)} (run --generate)")
        extras = {path.name for path in folder.glob("*.html")} - expected
        if extras:
            raise ValueError(f"remove stale route files in {folder.relative_to(ROOT)}: {', '.join(sorted(extras))}")


class PageMarkup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids, self.links = set(), []
        self.headings = 0

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if attrs.get("id"):
            if attrs["id"] in self.ids:
                raise ValueError(f"duplicate HTML id {attrs['id']}")
            self.ids.add(attrs["id"])
        if tag == "h1":
            self.headings += 1
        for field in ("href", "src", "data-url"):
            if attrs.get(field):
                self.links.append(attrs[field])


def check_build(destination, baseurl, incidents, sources):
    archive = destination / "security-archive"
    pages = [archive / "index.html", *(archive / name / "index.html" for name in
             ("incidents", "timeline", "sources", "analytics", "about"))]
    pages.extend(archive / "incidents" / row["slug"] / "index.html" for row in incidents)
    pages.extend(archive / "sources" / row["id"] / "index.html" for row in sources)
    parsed = {}
    for path in pages:
        markup = PageMarkup()
        markup.feed(path.read_text(encoding="utf-8"))
        if markup.headings != 1 or "main" not in markup.ids:
            raise ValueError(f"missing or duplicate heading/main in {path}")
        parsed[path] = markup
    for path, markup in parsed.items():
        relative = path.relative_to(destination).as_posix().removesuffix("index.html")
        for link in markup.links:
            parts = urlsplit(urljoin(baseurl + "/" + relative, link))
            if parts.scheme or parts.netloc:
                continue
            if baseurl and not parts.path.startswith(baseurl + "/"):
                raise ValueError(f"{path}: URL missing configured base path {link}")
            target = destination / unquote(parts.path.removeprefix(baseurl).lstrip("/"))
            if target.is_dir():
                target /= "index.html"
            if not target.is_file():
                raise ValueError(f"{path}: internal target missing {link}")
            fragment = unquote(parts.fragment)
            if fragment and target in parsed and fragment not in parsed[target].ids:
                raise ValueError(f"{path}: archive fragment missing {link}")
    published = json.loads((archive / "data.json").read_text(encoding="utf-8"))
    if published["incidents"] != incidents or published["sources"] != sources or published["timelines"] != load("timelines"):
        raise ValueError("published archive export differs from source data")
    print(f"build: {len(pages)} archive routes and internal links verified at {baseurl or '/'}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--generate", action="store_true", help="write Jekyll route front matter")
    parser.add_argument("--build", type=Path, help="verify generated Jekyll pages and links")
    parser.add_argument("--baseurl", default="")
    args = parser.parse_args()
    incidents, sources, timelines, taxonomy = [load(key) for key in ("incidents", "sources", "timelines", "taxonomy")]
    validate(incidents, sources, timelines, taxonomy)
    synchronize_routes(incidents, sources, args.generate)
    print(f"data: {len(incidents)} incidents, {len(sources)} sources, {sum(map(len, timelines.values()))} timeline entries")
    if args.build:
        check_build(args.build, args.baseurl, incidents, sources)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, AttributeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
