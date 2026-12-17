# CryptoBot — System Flow

> Flowcharts for the crypto prediction bot (bot version **v3.1**).
> GitHub renders the Mermaid blocks below natively — or paste any block into [mermaid.live](https://mermaid.live) to preview.

**One run = one scan cycle:** trigger → market data → universe filter → deep analysis (direction: 4h/1h/15m scoring) → **15m trade levels** (entry zone / SL / target, ~24h horizon) → **two Telegram boxes** (Box 1: Hit/Miss/Pending review · Box 2: new predictions, max 5, winrate as second column, USDT prices) → memory update.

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

    DELIVER["telegram.js<br>box 1: Hit/Miss/Pending review<br>box 2: new predictions (max 5)"]
    MEMORY["state-file.js<br>save predictions + provider memory"]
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

## 3. Prediction Lifecycle (Pending → Entered → Hit / Miss / Expired)

Each run first evaluates tracked predictions, then picks new ones. Two anti-stale rules: **entry gate** (Hit/Miss only counts after price actually reached the entry zone) and **24h TTL** (a prediction that never resolves becomes an expired Miss — nothing stays Pending forever). Trade levels come from **15m candles** so entry/SL/target sit near real execution prices; 4h/1h timeframes only set direction and score.

```mermaid
flowchart TD
    LOAD["load pending predictions<br>from .state"]
    FILL{"price reached<br>entry zone?"}
    ENT["mark entered = true<br>(trade is now active)"]
    EXP{"older than 24h TTL?"}
    EVAL{"entered?<br>price vs SL / target"}
    HIT["status = Hit<br>(target reached)"]
    MISS["status = Miss<br>(SL reached)"]
    EXPM["status = Miss<br>(expired, slot freed)"]
    PEND["stays Pending"]
    SCORED["new scan results<br>score 0-100 (4h/1h/15m direction)"]
    LVL["15m levels:<br>entry zone / SL / target<br>horizon ~24h"]
    GATE{"score >= 50?<br>(winrate target)"}
    SKIP["skip: already Pending"]
    PICK["top 5 by score<br>+ per-symbol winrate"]
    SEND["Box 1: Hit / Miss / Pending review<br>Box 2: new predictions table"]

    LOAD --> FILL
    FILL -- "yes" --> ENT --> EXP
    FILL -- "not yet" --> EXP
    EXP -- "yes" --> EXPM --> SEND
    EXP -- "no" --> EVAL
    EVAL -- "price <= SL" --> MISS
    EVAL -- "price >= target" --> HIT
    EVAL -- "in between" --> PEND
    SCORED --> GATE
    GATE -- "yes and fresh" --> LVL --> PICK
    GATE -- "already Pending" --> SKIP
    MISS --> SEND
    HIT --> SEND
    PEND --> SEND
    PICK --> SEND

    classDef proc fill:#EFF6FF,stroke:#3B82F6,stroke-width:1.5px,color:#1E293B
    classDef dec fill:#FFF7ED,stroke:#F59E0B,stroke-width:2px,color:#1E293B
    classDef ok fill:#F0FDF4,stroke:#10B981,stroke-width:1.5px,color:#1E293B
    classDef mut fill:#F1F5F9,stroke:#94A3B8,stroke-width:1.5px,color:#475569
    class LOAD,SCORED,LVL,ENT proc
    class FILL,EXP,EVAL,GATE dec
    class HIT,SEND ok
    class PEND,SKIP,PICK,MISS,EXPM mut
```

Box 1 rows (Hit first, then Miss, then Pending): `SYMBOL | Hit` · `SYMBOL | Miss` · `SYMBOL | Pending`.
Box 2 rows (all prices in USDT; **second column = per-symbol historical winrate**, no history yet → `new`): `SYMBOL | winrate | entryLow-entryHigh | target (x%) | SL(y%)` — e.g. `ETH | 62.5% | 1.255-1.265 | 1.35 (5%) | 1.245(1%)`, first prediction ever → `ICEN | new | 1.255-1.265 | 1.35 (5%) | 1.245(1%)`.

---

## 4. Telegram Delivery Logic

Messages go to **every chat** in the comma-separated `TG_CHAT_ID` list. If the list is empty, the bot discovers the chats automatically from Telegram's `getUpdates`.

```mermaid
flowchart TD
    MSG["message ready<br>review box / predictions box"]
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

**Key parameters** (all overridable in `scan.yml`): `PREDICTION_THRESHOLD=50` (winrate target), `PREDICTION_COUNT=5`, `PREDICTION_TTL_HOURS=24` (prediction horizon), `PREDICTION_MAX_TRACKED=15`, `CANDIDATES_LIMIT=18`, `FETCH_CONCURRENCY=4`, schedule `2-59/5 * * * *`.
