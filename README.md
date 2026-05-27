# 우리 동네 공공시설 찾기

"강남구 도서관 알려줘" — 이 한 마디면 됩니다.   
우리 동네 공공시설 찾기는 카카오 Kanana-O 음성 모델을 활용해, 서울 25개 구의 공공도서관·야경명소·장난감도서관 306곳을 자연어 대화로 탐색합니다. 화면을 보지 않고 말로만 검색하고, 길찾기까지 한 번에 이어집니다. 디지털 검색이 익숙하지 않은 사용자도 편하게 동네 정보를 얻을 수 있으며, Kanana-O의 DPO(Direct Preference Optimization) 학습 기반 감정 표현을 활용해 다정한 엄마 톤의 페르소나로 음성을 들려줍니다.   
(본 프로젝트는 Kanana-O 베타테스터 참여 작품입니다.)

🔗 **데모**: https://saif-kanana.vercel.app

![소개 영상](docs/demo.mp4)

![메인 화면](docs/screenshot.png)

### 🎙 음성 페르소나

다정한 동네 엄마 같은 친근한 반말 톤으로 안내합니다.   
 Kanana-O의 DPO 학습이 감정과 어조까지 음성에 반영해, 풍부한 감정과 톤으로 문장을 발화합니다.

```
사용자: 근처 야경 명소 알려줘
응답:  와, 좋은 곳 많이 있단다.
       오늘 같은 날 보러 가면 딱이겠다~
```

### 💬 자연스러운 멀티턴 대화

한 번 검색하면 끝나는 게 아닙니다. "거기 전화번호 알려줘", "거기 어떻게 가", "거기 몇 시까지 해" 같은 지시어로 이전 검색 컨텍스트를 이어 받아 자연스럽게 대화가 흘러갑니다.

```
사용자: 강남구 도서관 알려줘
응답:  어머, 강남구 공공도서관 찾아줄게~
       논현문화마루도서관, 논현도서관, 청담도서관 세 군데 있단다.

사용자: 거기 전화번호 알려줘
응답:  논현문화마루도서관 전화번호는 공이, 삼일오삼, 공일오일이야.

사용자: 거기 어떻게 가?
응답:  카카오맵 길 안내해줄게~
       (카카오맵 자동 실행)
```

---

## ✨ 주요 기능

| 기능 | 예시 발화 | 동작 |
|--|--|--|
| 자연어 시설 탐색 | "강남구 도서관 알려줘" | 지도/카드 갱신 + 음성 안내 |
| 카테고리 필터 | "근처 야경 명소", "마포구 장난감도서관" | 3개 카테고리 분류 |
| 시간 필터 | "지금 열린 도서관" | 현재 운영 중인 곳만 |
| 멀티턴 컨텍스트 | "거기 전화번호" / "거기 어떻게 가" / "거기 몇 시까지 해" | 이전 검색의 첫 시설을 자동으로 가리킴 |
| 상세 정보 | "거기 전화번호 뭐야" | 전화번호 한글 발음 ("공이, 삼일오삼, ...") |
| 길찾기 연동 | "마포중앙도서관 가는 방법" | 카카오맵 길찾기 즉시 열기 |
| 클러스터링 지도 | (마커 클릭) | 25개 구별 그룹화 |

## 🛠 기술 스택

| 영역 | 사용 기술 |
|--|--|
| Frontend | Next.js 14 (App Router) · TypeScript · Tailwind CSS |
| 지도 | Leaflet · react-leaflet · react-leaflet-cluster |
| 음성 AI | [Kanana-O](https://huggingface.co/kakaocorp/Kanana-1.5-o-9.8B-instruct-2602-API_Doc)  |
| 음성 출력 | Web Audio API + AudioBufferSourceNode (24kHz 16-bit mono PCM 스트림) |
| 배포 | Vercel  |


## 🔄 동작 흐름

```
마이크 탭
  ↓
1차 호출 — Kanana-O ASR + 의도 분류 (text only, JSON)
  transcript / intent / filter / context_ref
  ↓
화면 즉시 갱신 (시설 카드 + 지도 마커)
  ↓
2차 호출 — 자연 응답 + audio output (modalities: ["text","audio"])
  다정한 엄마 톤 페르소나 적용된 음성 스트림
  ↓
AudioContext에 24kHz PCM 청크 schedule → 재생

(action_directions만 예외: 1-pass로 즉시 카카오맵 연동)
```

## 📁 프로젝트 구조

```
app/
├── api/voice/              # Kanana-O 연동 메인 라우트 (Demo 모드 자동 분기)
├── test/                   # 텍스트 모드 검증 페이지 (음성 변수 분리한 회귀 테스트)
├── page.tsx                # 메인 화면 (지도 + 시설 카드 + 음성 인터페이스)
└── layout.tsx
components/                 # UI 컴포넌트 (지도·시설 카드·음성 버튼·디버그 패널)
hooks/                      # 음성 녹음·세션 상태머신·위치 감지 훅
lib/
├── kanana-prompt.ts        # 시스템 프롬프트 + 메시지 빌더
├── facility-context.ts     # 2-pass 분기, 시설 매칭, 멀티턴 컨텍스트 유지
├── intent.ts               # IntentJSON 정규화 + UI 상태 적용
├── audio-player.ts         # 24kHz PCM 청크 재생 (AudioContext)
└── (tts / wav / kakao / distance / types)   # 폴백 TTS · WAV 인코딩 · 딥링크 · 유틸
config/
├── facilities.json         # 서울 25구 공공시설 306곳
└── seoul_municipalities_geo_simple.json   # 25구 경계 GeoJSON
```

## 📊 데이터셋

서울 25개 구 공공시설 **306곳** (`config/facilities.json`)

| 카테고리 | 개수 | 원본 |
|--|--|--|
| 공공도서관 | 215 | 서울 열린데이터광장 — 서울시 공공도서관 현황정보 |
| 야경명소 | 51 | 서울 열린데이터광장 — 서울시 야경명소 정보 |
| 장난감도서관 | 40 | 서울 열린데이터광장 — 서울시 장난감 도서관 위치 현황 |

각 시설은 동일 스키마(`id`, `name`, `category`, `district`, `address`, `phone`, `hours`, `lat`, `lng`)로 정리. 야경명소의 세부 서브카테고리는 단일 카테고리로 통일.

### 📚 데이터 출처

- **공공시설 데이터**: 서울 열린데이터광장([data.seoul.go.kr](https://data.seoul.go.kr)) CSV 3종 통합
- **데이터 가공자**: [@datajuny](https://github.com/datajuny) — 위 3개 CSV를 동일 스키마로 가공해주셨습니다. 
- **구 경계 GeoJSON**: [github.com/southkorea/seoul-maps](https://github.com/southkorea/seoul-maps) — 공개 라이선스

## 🚀 시작하기

```bash
# 1. 의존성 설치
npm install

# 2. 환경 변수 설정 (.env.local)
KANANA_O_API_KEY=<카카오클라우드 API 키>
KANANA_O_BASE_URL=https://kanana-o.a2s-endpoint.kr-central-2.kakaocloud.com/v1
KANANA_O_VOICE=preset_spk_1
NEXT_PUBLIC_AUDIO_OUTPUT_MODE=pcm

# 3. 개발 서버
npm run dev

# 4. API 키 없이 데모 모드
NEXT_PUBLIC_VOICE_API_MODE=demo npm run dev
```

## 📄 라이선스

각 출처의 라이선스를 따릅니다.
