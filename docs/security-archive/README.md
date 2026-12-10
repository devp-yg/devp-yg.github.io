# 대한민국 사이버 보안 사고 아카이브 운영

공개 경로는 `/security-archive/`입니다. 기존 Jekyll 레이아웃과 내비게이션을 사용합니다. 검색·필터·내보내기와 차트는 브라우저에서 작동하며, 사건과 출처의 문서는 빌드 시 HTML로 생성됩니다.

## 사건 및 출처 편집

| 파일 | 역할 |
| --- | --- |
| `_data/security_archive/incidents.json` | 사건, 분류, 확인 상태, 사건 요약, 피해 수치, 출처 ID |
| `_data/security_archive/sources.json` | 원문 주소, 원제목, 자체 요약, 출처별 근거 |
| `_data/security_archive/timelines.json` | 사건 진행 및 중요 변경 이력 |
| `_data/security_archive/taxonomy.json` | 산업, 유형, 단위, 조사 상태 및 화면 표시명 |

1. 정부 조사·처분, 관계기관 발표, 기업 통지와 보도 순으로 확인합니다. 동일 기관 내 별개 사건은 발생 시기와 영향 시스템을 비교합니다. 기존 사건의 후속 자료는 기존 ID에 붙입니다. 실제 침해가 확인되기 전까지는 후보 목록에서 검토합니다.
2. 새 자료는 고유한 소문자 영문 ID와 정규 URL을 지정합니다. 자료가 여러 사건에 해당하면 `incidentIds`에서 관계를 추가합니다. 사건의 `sourceIds`도 같은 관계를 반영합니다.
3. 사건의 해석은 `technicalAnalysis`·`lessons`에 씁니다. 공개 근거로 확인한 사실은 해당 필드와 `fieldSources`에 기록합니다. 일자가 확인되지 않으면 `null`을 쓰고, 월이나 기간 자료는 요약에 표시합니다. `disclosedAt`에는 현재 확보한 최초 공개 날짜를 씁니다. 이전 보도를 찾으면 타임라인과 함께 고칩니다.
4. 피해 수치는 `impactReports`에 발표일, 발표자, 값, 단위, 모집단, 근거 ID, 확정 여부를 기록합니다. 같은 단위에서 동일 지표가 갱신되면 같은 `key`를 쓰고 이전 값과의 차이를 적습니다. 인원, 계정, 레코드와 범위가 다른 집계는 별개 키를 사용합니다. `primaryImpact`는 대표로 표시할 수치 키입니다. `penaltyReports`에는 해당 사고와 직접 연결된 과징금을 기록하고 다른 위반을 포함한 기관 총액은 상세 설명에서 밝힙니다.
5. 금액, 피해 규모, 발견 시점, 원인, 처분 등의 중요한 변경을 기존 사건의 `timelines.json`에 추가합니다. 근거에는 해당 결정을 다루는 출처 ID를 기록합니다. 새 피해 보고가 없으면 기존 수치를 보존합니다.
6. 문서 보존은 재배포 가능 범위를 확인한 뒤 `security-archive/documents/`에 원본을 두고 출처의 `archivedFile`, `license`, `sha256`을 채웁니다. 원문 페이지와 다른 공식 게시본도 연결할 수 있습니다. 언론 원문 전문, 무허가 이미지, 유출 자료와 비밀정보는 보관하지 않습니다.
7. 루트에서 검증하고 생성된 상세 페이지를 데이터와 함께 커밋합니다.

```sh
python3 scripts/security-archive/validate.py --generate
jekyll build
python3 scripts/security-archive/validate.py --build _site
```

GitHub Pages에서 쓰는 Jekyll 버전으로 실행하거나 `Security Archive` Actions 검사를 확인합니다. `--generate`는 자료에 대응하는 상세 페이지 front matter를 갱신합니다. 누락되거나 오래된 경로와 연결을 검사합니다. 사건 URL은 검색·인용에 쓰이므로 식별자를 유지합니다. 공개 URL을 변경해야 할 때는 기존 주소에 리디렉션을 둡니다.

## 매일 수집 및 편집 검토

GitHub Actions의 `Security Archive`에는 오전 9시 KST 예약 실행과 수동 실행이 있습니다. 예약 워크플로는 기본 브랜치에 반영된 뒤 동작합니다. GitHub 큐 상황에 따라 시작이 지연될 수 있습니다.

- 정책브리핑 공식 공개 목록과 연합뉴스TV RSS에서 제목, 날짜, 발행처, URL을 수집합니다. URL 정규화로 이미 등록된 출처와 중복 후보를 줄이고, 제목의 기관명과 태그로 기존 사건을 제안합니다. 자료의 사실성이나 사건 일치 여부는 편집자가 판단합니다.
- `security-archive-review` 실행 산출물에서 후보 목록과 출처 링크 상태를 내려받을 수 있습니다. 수집 오류는 Actions 로그 및 `collectionFailures`에 남습니다. 수집 워크플로는 공개 사건 데이터에 쓰기 작업을 하지 않습니다.
- 기본 브랜치에서 수동 실행할 때 `open_review_pr`를 선택하면 검토 대기열 변경을 담은 초안 PR을 엽니다. 이 기능에는 저장소의 Actions 설정에서 GitHub Actions의 PR 생성 허용이 필요합니다. 해당 옵션을 쓰지 않아도 산출물에서 후보를 검토할 수 있습니다. 후보가 없으면 브랜치나 PR을 생성하지 않습니다.
- 승인한 자료는 데이터 편집 절차에 따라 별도 검토 PR로 반영합니다. 주 브랜치에 병합되면 기존 GitHub Pages 배포가 처리합니다. 공개 요약은 근거를 읽고 작성합니다. 현재 수집에는 AI API 키가 필요하지 않습니다.
- 외부 링크의 HTTP 응답과 본문, 사건 정보가 일치하는지 확인합니다. 요청 제한 또는 서버 오류는 실패와 구분해 기록합니다. 자동 링크 상태 결과는 기존 사건 출처의 검증을 덮어쓰지 않습니다.

```sh
python3 scripts/security-archive/collect.py --output /tmp/security-archive-candidates.json
python3 scripts/security-archive/check_links.py --output /tmp/security-archive-links.json
```

## 초기 범위와 확장

윤석열 정부 출범일인 2022년 5월 10일부터 최초 공개된 국내 관련 사건을 선별 등록합니다. 출범 전에 시작됐더라도 처음 공개된 날이 수집 기간에 해당하면 시작 시점과 공개 시점을 구분해 기재합니다. 이후 정부 시기 사건도 같은 기준을 적용합니다. 멀티캠퍼스와 현대엘리베이터는 개별 사고의 범위와 출처가 확인되는 대로 편집 검토합니다. 2022년 5월 10일보다 먼저 공개된 사건의 소급 조사, 연간 분석 보고서, 추가 기관 피드는 이후 확장 항목입니다.
