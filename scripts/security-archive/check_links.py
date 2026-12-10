#!/usr/bin/env python3
"""Check curated public source links, retaining restricted and failed checks in a report."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from urllib.error import HTTPError

from collect import fetch

from validate import load


def result(url):
    try:
        fetch(url)
        return {"httpStatus": 200, "status": "available"}
    except HTTPError as error:
        status = "restricted" if error.code in {400, 401, 403, 429, 451} else "unavailable"
        return {"httpStatus": error.code, "status": status}
    except (TimeoutError, OSError, ValueError) as error:
        return {"httpStatus": None, "status": "unverified", "detail": str(error)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    sources = load("sources")
    urls = sorted({source[key] for source in sources for key in ("originalUrl", "alternateUrl", "archivedUrl")
                   if source.get(key)})
    with ThreadPoolExecutor(max_workers=6) as pool:
        checks = dict(zip(urls, pool.map(result, urls)))
    report = [{**checks[source["originalUrl"]], "sourceId": source["id"], "url": source["originalUrl"],
               "alternatives": [{"url": source[key], **checks[source[key]]} for key in ("alternateUrl", "archivedUrl")
                                if source.get(key)]} for source in sources]
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for status in ("available", "restricted", "unavailable", "unverified"):
        print(f"{status}: {sum(row['status'] == status for row in report)}")


if __name__ == "__main__":
    main()
