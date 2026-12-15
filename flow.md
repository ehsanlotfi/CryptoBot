# CryptoBot — System Flow

> Flowcharts for the crypto signal bot (bot version **v2.4**).
> GitHub renders the Mermaid blocks below natively — or paste any block into [mermaid.live](https://mermaid.live) to preview.

**One run = one 4-second scan cycle:** trigger → market data → universe filter → deep analysis → scoring → Telegram delivery → memory update.

---

## 1. High-Level Pipeline

```mermaid
flowchart TD
    CRON["GitHub cron<br>'2-59/5 * * * *'<br>every 5 minutes"]
    MANUAL["workflow_dispatch<br>manual 'Run workflow'"]

    subgraph PIPE["scan pipeline (scan.js)"]
        INIT["run.js startup<br>log version + run type<br>load .state + preferred provider"]
        DATA["providers.js<br>CoinGecko top-100 coins<br>+ exchange ticker/kline chain"]
        UNI["universe filter<br>USDT pairs + volume threshold<br>top 18 candidates"]
        ANA["deep analysis<br>klines 15m / 1h / 4h<br>EMA, RSI, ATR, ADX, Bollinger"]
        SCORE["strategy.js<br>setup detection, score 0-100<br>entry / SL / TP levels"]
    end

    DELIVER["telegram.js<br>signals or 'no setup found' report"]
    MEMORY["state-file.js<br>save cooldown + provider memory"]
    SUMMARY["GitHub Actions Summary<br>Markdown run report"]

    CRON --> INIT
    MANUAL --> INIT
    INIT --> DATA --> UNI --> ANA --> SCORE --> DELIVER
    DELIVER --> MEMORY
    DELIVER --> SUMMARY

    classDef trig fill:#DBEAFE,stroke:#3B82F6,stroke-width:2px,color:#1E293B
    classDef proc fill:#EFF6FF,stroke:#3B82F6,stroke-width:1.5px,color:#1E293B
    classDef store fill:#F5F3FF,stroke:#8B5CF6,stroke-width:1.5px,color:#1E293B
    class CRON,MANUAL trig
    class INIT,DATA,UNI,ANA,SCORE proc
    class MEMORY,SUMMARY store
    style PIPE fill:#F8FAFC,stroke:#94A3B8,stroke-width:1px
```

---

## 2. Data Provider Fallback Chain

Exchanges are tried in order; blocked endpoints (HTTP 451/403 from US runners) are skipped, and the first working exchange is remembered for the next run.

```mermaid
flowchart LR
    REQ["data request<br>tickers + klines"]
    PREF{"preferred provider<br>saved in .state?"}
    FIRST["try preferred first"]
    CHAIN["binance -> bybit -> okx<br>-> gate -> kucoin"]
    OKQ{"HTTP OK?"}
    NEXT["skip to next exchange<br>(451 / 403 / timeout)"]
    SAVE["save as preferred<br>.state/provider.txt"]
    ERR["all providers failed<br>run marked failed"]

    REQ --> PREF
    PREF -- "yes" --> FIRST --> OKQ
    PREF -- "no" --> CHAIN --> OKQ
    OKQ -- "success" --> SAVE
    OKQ -- "blocked" --> NEXT --> CHAIN
    OKQ -- "none worked" --> ERR

    classDef proc fill:#EFF6FF,stroke:#3B82F6,stroke-width:1.5px,color:#1E293B
    classDef dec fill:#FFF7ED,stroke:#F59E0B,stroke-width:2px,color:#1E293B
    classDef ok fill:#F0FDF4,stroke:#10B981,stroke-width:1.5px,color:#1E293B
    classDef bad fill:#FEF2F2,stroke:#EF4444,stroke-width:1.5px,color:#991B1B
    class REQ,FIRST,CHAIN,NEXT proc
    class PREF,OKQ dec
    class SAVE ok
    class ERR bad
```

---

## 3. Scoring and Reporting Decisions

Per-symbol decisions (thresholds from `scan.yml` env). After all symbols are processed, the bot guarantees exactly one outcome per run.

```mermaid
flowchart TD
    SYM["symbol analyzed<br>score 0-100"]
    G{"score >= 70?<br>(SIGNAL_THRESHOLD)"}
    COOL{"cooldown fresh?<br>(4h per symbol+setup)"}
    SEND["send BUY signal<br>max 5 per run"]
    DUP["skipped: duplicate"]
    NEAR["near-signal list<br>(score 60-69)"]
    NONE["no setup (score < 60)"]
    SENT{"nothing sent<br>in this run?"}
    NRES["send 'no setup found' report<br>market status + nearest 3<br>(ALWAYS_REPORT=1)"]
    HB["daily heartbeat status<br>every 24h (ALWAYS_REPORT=0)"]

    SYM --> G
    G -- "yes" --> COOL
    COOL -- "yes" --> SEND
    COOL -- "no" --> DUP
    G -- "60-69" --> NEAR
    G -- "below" --> NONE
    SEND --> SENT
    DUP --> SENT
    NEAR --> SENT
    NONE --> SENT
    SENT -- "yes" --> NRES
    SENT -- "no (legacy mode)" --> HB

    classDef proc fill:#EFF6FF,stroke:#3B82F6,stroke-width:1.5px,color:#1E293B
    classDef dec fill:#FFF7ED,stroke:#F59E0B,stroke-width:2px,color:#1E293B
    classDef ok fill:#F0FDF4,stroke:#10B981,stroke-width:1.5px,color:#1E293B
    classDef mut fill:#F1F5F9,stroke:#94A3B8,stroke-width:1.5px,color:#475569
    class SYM,SEND proc
    class G,COOL,SENT dec
    class NRES,HB ok
    class DUP,NEAR,NONE mut
```

---

## 4. Telegram Delivery Logic

Messages go to **every chat** in the comma-separated `TG_CHAT_ID` list. If the list is empty, the bot discovers the chats automatically from Telegram's `getUpdates`.

```mermaid
flowchart TD
    MSG["message ready<br>signal / near / status / no-result"]
    TOK{"TG_BOT_TOKEN set?"}
    WARN["Summary warning:<br>'Telegram not configured'"]
    SRC{"chat ids available?"}
    DISC["auto-discover via getUpdates<br>(chats that messaged the bot)"]
    LOOP["send to each chat<br>POST /sendMessage"]
    RES{"per-chat results"}
    OKG["sent = true<br>(all chats delivered)"]
    PART["sent = true<br>log 'sent to X of N chats'<br>+ per-chat reasons"]
    FAILG["sent = false<br>reason written to Summary"]

    MSG --> TOK
    TOK -- "no" --> WARN
    TOK -- "yes" --> SRC
    SRC -- "comma list" --> LOOP
    SRC -- "empty" --> DISC --> LOOP
    LOOP --> RES
    RES -- "all delivered" --> OKG
    RES -- "some failed" --> PART
    RES -- "all failed" --> FAILG

    classDef proc fill:#EFF6FF,stroke:#3B82F6,stroke-width:1.5px,color:#1E293B
    classDef dec fill:#FFF7ED,stroke:#F59E0B,stroke-width:2px,color:#1E293B
    classDef ok fill:#F0FDF4,stroke:#10B981,stroke-width:1.5px,color:#1E293B
    classDef bad fill:#FEF2F2,stroke:#EF4444,stroke-width:1.5px,color:#991B1B
    class MSG,DISC,LOOP proc
    class TOK,SRC,RES dec
    class OKG,PART ok
    class WARN,FAILG bad
```

**Per-chat failure handling** (one bad chat never blocks the others):

| Telegram response | Bot behavior |
|---|---|
| `200 OK` | Chat counted as delivered |
| `chat not found` | That chat fails with a hint (`/start` + `getUpdates`); with a **single** id in the list, the bot auto-discovers the right chat once and retries |
| `429 Too Many Requests` | Waits `retry_after` seconds, retries once |
| `Unauthorized` | Token invalid — stops with a clear reason |
| `Forbidden (blocked)` | Reported per chat in the run log |

---

## 5. Error Handling Matrix

| Failure | Handling | Visible where? |
|---|---|---|
| Exchange ticker/kline `HTTP 429/5xx` | `jfetch` retries up to 3x with backoff (honors `Retry-After`) | Only if all retries fail |
| `HTTP 451/403` (geo-blocked exchange) | Provider skipped instantly, next in chain | Provider errors in Summary |
| CoinGecko rate limit | Retry, then fallback to volume-based ranking | Notice in Summary |
| Klines fail for one symbol | Symbol skipped, scan continues | `klines ... failed: HTTP 429` in errors |
| Telegram send failure | Per-chat reason, partial success still counts | Summary + run log |
| Fatal run error | `result.ok = false`, red X on the workflow run | Job status |

---

## 6. Module Map

| Stage | Files |
|---|---|
| Scheduling / CI | `.github/workflows/scan.yml`, `.github/workflows/keepalive.yml` |
| Entry & reporting | `run.js` |
| Pipeline & decisions | `scan.js`, `strategy.js` |
| Data layer | `providers.js`, `indicators.js` |
| Delivery | `telegram.js`, `format.js` |
| Config & memory | `config.js`, `state-file.js` |
| Docs & QA | `README.md`, `flow.md`, `test.js`, `package.json` |

**Key parameters** (all overridable in `scan.yml`): `SIGNAL_THRESHOLD=70`, `NEAR_THRESHOLD=60`, `CANDIDATES_LIMIT=18`, `MAX_SIGNALS_PER_RUN=5`, `COOLDOWN_HOURS=4`, `ALWAYS_REPORT=1`, `FETCH_CONCURRENCY=4`, schedule `2-59/5 * * * *`.
