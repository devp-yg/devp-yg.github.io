#!/usr/bin/env python3
"""Find public source metadata for editorial review without changing archive records."""

import argparse
from datetime import datetime
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from subprocess import run
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser
from xml.etree import ElementTree
from zoneinfo import ZoneInfo

from validate import ROOT, SENSITIVE, canonical_url, load, public_url

POLICY = "https://www.korea.kr/briefing/pressReleaseList.do"
NEWS_FEED = "https://www.yonhapnewstv.co.kr/browse/feed/"
USER_AGENT = "Devp-YG-Security-Archive"
KST = ZoneInfo("Asia/Seoul")
KEYWORDS = re.compile(r"개인\s*정보.*(?:유출|탈취)|(?:유출|탈취).*개인\s*정보|"
                      r"신용정보\s*유출|침해\s*사고|랜섬웨어|해킹|무단\s*(?:소액)?결제")
QUEUE = ROOT / "docs/security-archive/candidates.json"


def fetch(url):
    response = run(["curl", "--silent", "--show-error", "--location", "--max-redirs", "4",
                    "--max-time", "15", "--max-filesize", str(5 * 1024 * 1024),
                    "--proto", "=https", "--proto-redir", "=https", "--user-agent", USER_AGENT,
                    "--write-out", "\n%{http_code}", url], capture_output=True, check=False)
    if response.returncode:
        raise OSError(response.stderr.decode(errors="replace").strip())
    content, _, status = response.stdout.rpartition(b"\n")
    if not 200 <= int(status) < 300:
        raise HTTPError(url, int(status), "HTTP error", {}, None)
    return content


def policy_allowed(url):
    robots_url = urljoin(url, "/robots.txt")
    try:
        raw = fetch(robots_url)
    except HTTPError as error:
        if error.code == 404:
            return True
        raise
    robots = RobotFileParser(robots_url)
    robots.parse(raw.decode("utf-8", errors="replace").splitlines())
    return robots.can_fetch(USER_AGENT, url)


class PolicyListings(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.record = None
        self.field = None
        self.items = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        href = attrs.get("href", "")
        if tag == "a" and href.startswith("/briefing/pressReleaseView.do?newsId="):
            self.record = {"url": urljoin(POLICY, href.split("&", 1)[0]), "title": [], "source": []}
        elif self.record is not None and tag == "strong":
            self.field = "title"
        elif self.record is not None and tag == "span" and attrs.get("class") == "source":
            self.field = "source"

    def handle_endtag(self, tag):
        if self.record is not None and tag == "a":
            title = " ".join("".join(self.record["title"]).split())
            metadata = [entry.strip() for entry in self.record["source"] if entry.strip()]
            if title and len(metadata) >= 2 and re.fullmatch(r"\d{4}[.-]\d{2}[.-]\d{2}", metadata[0]):
                self.items.append({"title": title, "publisher": metadata[1], "url": self.record["url"],
                                   "publishedAt": metadata[0].replace(".", "-")})
            self.record = self.field = None
        elif tag == "strong" and self.field == "title":
            self.field = None

    def handle_data(self, text):
        if self.record is not None and self.field is not None:
            self.record[self.field].append(text)


def policy_items(url):
    parser = PolicyListings()
    parser.feed(fetch(url).decode("utf-8-sig"))
    if not parser.items:
        raise ValueError("no policy listings recognized")
    return parser.items


def rss_items(url):
    feed = ElementTree.fromstring(fetch(url))
    items = feed.findall("./channel/item")
    if not items:
        raise ValueError("no RSS items recognized")
    return [{"title": row.findtext("title", "").strip(), "url": row.findtext("link", "").strip(),
             "publishedAt": parsedate_to_datetime(row.findtext("pubDate")).astimezone(KST).date().isoformat(),
             "publisher": "연합뉴스TV"} for row in items]


def candidate_matches(title, incidents):
    normalized = re.sub(r"[\W_]+", "", title.casefold())
    matches = []
    for incident in incidents:
        names = incident["organization"].split(" · ") + incident["tags"]
        if any(len(name) >= 2 and re.sub(r"[\W_]+", "", name.casefold()) in normalized for name in names):
            matches.append(incident["id"])
    return matches


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--days", type=int, default=14)
    args = parser.parse_args()
    if not 1 <= args.days <= 30:
        parser.error("--days must be between 1 and 30")
    sources = load("sources")
    incidents = load("incidents")
    seen = {canonical_url(row[key]) for row in sources for key in ("originalUrl", "canonicalUrl", "alternateUrl")
            if row.get(key)}
    if QUEUE.is_file():
        seen.update(canonical_url(row["url"]) for row in json.loads(QUEUE.read_text(encoding="utf-8"))["candidates"])
    today = datetime.now(KST).date()
    endpoints = {
        "정책브리핑 개인정보위": (POLICY + "?repCode=C00019", policy_items),
        "정책브리핑 보도자료": (POLICY, policy_items),
        "정책브리핑 보도자료 2": (POLICY + "?pageIndex=2", policy_items),
        "연합뉴스TV RSS": (NEWS_FEED, rss_items),
    }
    candidates, failures = {}, {}
    for name, (url, reader) in endpoints.items():
        try:
            if not policy_allowed(url):
                raise ValueError("robots.txt disallows collection")
            listing = reader(url)
        except (HTTPError, TimeoutError, ValueError, ElementTree.ParseError, OSError) as error:
            message = f"{type(error).__name__}: {error}"
            print(f"{name}: {message}", file=sys.stderr)
            failures[name] = message
            continue
        print(f"{name}: inspected {len(listing)} titles")
        for item in listing:
            published = datetime.fromisoformat(item["publishedAt"]).date()
            if not (0 <= (today - published).days < args.days and public_url(item["url"])
                    and KEYWORDS.search(item["title"]) and not SENSITIVE.search(item["title"])):
                continue
            host = urlsplit(item["url"]).hostname
            if host not in {"www.korea.kr", "m.korea.kr", "www.yonhapnewstv.co.kr", "yonhapnewstv.co.kr"}:
                continue
            key = canonical_url(item["url"])
            if key not in seen:
                item["possibleIncidentIds"] = candidate_matches(item["title"], incidents)
                candidates.setdefault(key, item)
    result = {
        "checkedAt": today.isoformat(),
        "status": "review-required",
        "candidates": sorted(candidates.values(), key=lambda row: (row["publishedAt"], row["url"]), reverse=True),
        "collectionFailures": failures,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix(".tmp")
    tmp.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(args.output)
    print(f"{len(candidates)} candidates for review; {len(failures)} failed endpoints")
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    main()
