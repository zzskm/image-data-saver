# Image Data Saver (Firefox & Firefox for Android)

모바일 데이터 절약을 위해 **썸네일·아이콘은 그대로 표시하고 큰 이미지만 차단**한 뒤, 사용자가 탭할 때 이미지를 다운로드해 **로컬 캐시(IndexedDB)로 재사용**하는 Firefox / Firefox for Android 확장프로그램입니다.

- Repository: `https://github.com/zzskm/image-data-saver`
- AMO Add-on ID: `image-data-saver@zzskm.github.io`

## 주요 기능

- **썸네일 유지 / 큰 이미지만 차단 (2단계 필터링)**
  - `webRequest.onHeadersReceived`에서 `Content-Length` 응답 헤더를 확인해 기준 용량(기본 `50 KB`) 이하의 작은 썸네일·아이콘·아바타는 본문 다운로드 전에 바로 허용합니다.
  - 예: `https://aagag.com/` 모바일 목록의 `/mini/*.jpg` 썸네일(~3 KB)은 그대로 보이고, 게시글 본문의 큰 이미지(150 KB ~ 수 MB)만 차단되어 플레이스홀더(`🖼 탭하여 이미지 보기 (167 KB)`)로 표시됩니다.
  - 썸네일 URL 패턴(기본 `/mini/`, `/thumb/`, `_thumb`, `/avatar`, `/icon` 등) 및 최소 차단 용량(`0 KB` 전체 차단 ~ 사용자 지정 KB)을 팝업과 설정 페이지에서 자유롭게 조정할 수 있습니다.
- **하이브리드 캐싱 & 자동 CSP 폴백**
  - 탭한 이미지는 백그라운드에서 `fetch()`(쿠키 + 원본 페이지 `Referer` 포함)로 받아 **IndexedDB(LRU 캐시)**에 저장한 뒤 `blob:` URL로 표시합니다.
  - 이미 캐시된 이미지는 재방문 시 `onBeforeRequest`에서 즉시 차단(네트워크 전송 0바이트)하고 IndexedDB에서 즉시 복원합니다.
  - 보안 정책(CSP `img-src`)이 `blob:`을 차단하는 사이트에서는 CSP 헤더를 변조하지 않고 **URL 허용 목록(방식 A)으로 자동 폴백**합니다.
- **모바일 웹 호환성**
  - `<picture>` / `srcset` 반응형 이미지 대응.
  - 링크(`<a>`)나 라이트박스 내부 이미지 탭 시 페이지 이동 대신 이미지만 로드.
  - 실제 서버 404 에러와 확장프로그램 차단을 구분해, 사이트 자체의 에러 폴백(예: `.webp` → `.jpg` 전환)을 깨뜨리지 않음.
- **모바일 친화적 팝업 & 설정 UI**
  - 전체 ON/OFF, 현재 사이트 예외 허용(화이트리스트), 현재 페이지 이미지 모두 보기, 용량 기준 빠른 전환, 캐시 현황 확인 및 삭제.

## 프로젝트 구조

```text
image-data-saver/
├── src/                    # AMO 제출 및 web-ext 실행 루트
│   ├── manifest.json       # MV2 + gecko_android + data_collection_permissions
│   ├── background.js       # IndexedDB LRU 캐시 + webRequest 2단계 필터
│   ├── content.js          # 플레이스홀더, 탭 로드, <picture>/CSP 폴백
│   ├── lib/
│   │   ├── settings.js     # 기본 설정, 호스트/용량 유틸
│   │   └── filter.js       # 차단/허용 판단 순수 함수
│   ├── popup/              # 툴바/모바일 확장 팝업 UI
│   ├── options/            # 상세 설정 페이지
│   └── icons/              # 48/96/128 PNG & SVG 아이콘
├── scripts/
│   ├── generate-icons.mjs  # PNG 아이콘 생성기 (외부 의존성 없음)
│   └── build-dev.mjs       # Unlisted 실기 테스트용 -dev ID 패키지 빌더
├── tests/
│   └── filter.test.mjs     # Node.js 단위 테스트
└── package.json
```

## 테스트 및 실행

### 1. 단위 테스트 & 린트
```bash
npm test
npm run lint
```

### 2. PC Firefox 모바일 모드 빠른 테스트 (ADB/서명 불필요)
```bash
npm run run:desktop
```
실행된 Firefox에서 `Ctrl + Shift + M` (반응형 디자인 모드)을 켜고 User-Agent를 Android Firefox로 설정하면 모바일 사이트(`https://aagag.com/` 등)에서 즉시 동작을 확인할 수 있습니다.

### 3. ADB 없이 Android 실기 테스트 (AMO Unlisted `.xpi`)
1. 테스트 전용 ID(`image-data-saver-dev@zzskm.github.io`)로 패키지를 빌드합니다 (정식 Listed ID와 충돌 방지):
   ```bash
   npm run build:dev
   ```
2. 생성된 `dist/image_data_saver_dev-1.0.0.zip`을 [AMO Developer Hub](https://addons.mozilla.org/developers/)에 **On your own (비공개 / Unlisted)**로 업로드해 자동 서명된 `.xpi`를 다운로드합니다.
3. `.xpi`를 폰으로 옮긴 뒤, Android Firefox에서 **설정 > Firefox 정보 > 로고 5번 탭** → **파일에서 확장 기능 설치**로 설치합니다.

## AMO(addons.mozilla.org) 공개 배포

```bash
npm run lint
npm run build
```

생성된 `dist/image_data_saver-1.0.0.zip`을 [Mozilla Add-on Developer Hub](https://addons.mozilla.org/developers/)에 **On this site (공개 배포)**로 업로드하고, 호환 플랫폼에 **Firefox** 및 **Firefox for Android**가 모두 선택되었는지 확인합니다.
