#!/usr/bin/env python3
"""Lädt echte OHLCV-Kerzen der Hyperliquid-Perps (BTC, ETH) und schreibt data/dataset.js.

Quelle: POST https://api.hyperliquid.xyz/info  {"type":"candleSnapshot", ...}
Laut offizieller Doku sind nur die letzten 5000 Kerzen je Intervall verfügbar.
Es werden nur abgeschlossene Kerzen gespeichert (Schlusszeit T < Abrufzeit).
"""
import json, subprocess, time, pathlib, datetime as dt

COINS = ["BTC", "ETH"]
INTERVALS = {"15m": 15 * 60_000, "1h": 3_600_000, "4h": 14_400_000}
API = "https://api.hyperliquid.xyz/info"
OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "dataset.js"
OUT_FUNDING = pathlib.Path(__file__).resolve().parent.parent / "data" / "funding.js"
HOUR = 3_600_000


def post(body):
    raw = subprocess.check_output(["curl", "-sf", "-m", "60", "-X", "POST", API, "-H", "Content-Type: application/json", "-d", json.dumps(body)])
    return json.loads(raw)


def fetch_funding(coin, start, now):
    """Stündliche Funding-Raten (fundingHistory liefert max. 500 Einträge je Abruf)."""
    out = {}
    t = start
    while t < now:
        rows = post({"type": "fundingHistory", "coin": coin, "startTime": t})
        if not rows:
            break
        for r in rows:
            out[r["time"] // HOUR] = float(r["fundingRate"])
        nxt = rows[-1]["time"] + 1
        if nxt <= t:
            break
        t = nxt
        time.sleep(0.3)
    h0, h1 = min(out), max(out)
    rates = [out.get(h) for h in range(h0, h1 + 1)]
    return {"t0": h0 * HOUR, "step": HOUR, "rates": rates}


def fetch(coin, interval, start, end):
    body = json.dumps({"type": "candleSnapshot", "req": {"coin": coin, "interval": interval, "startTime": start, "endTime": end}})
    raw = subprocess.check_output(["curl", "-sf", "-m", "60", "-X", "POST", API, "-H", "Content-Type: application/json", "-d", body])
    return json.loads(raw)


def num(x):
    f = float(x)
    return int(f) if f.is_integer() else round(f, 6)


def main_funding_only():
    """Nur Funding nachladen, Kerzen-Datensatz unverändert lassen."""
    import re
    txt = OUT.read_text()
    data = json.loads(re.search(r"export const DATASET = (.*);\n", txt, re.S).group(1))
    now = data["meta"]["fetchedAt"]
    start = min(s["candles"][0][0] for s in data["series"].values()) - 2 * 86_400_000
    funding = {"meta": {"source": "Hyperliquid fundingHistory (stündlich, Rate je Stunde)", "fetchedAt": int(time.time() * 1000)}}
    for coin in COINS:
        f = fetch_funding(coin, start, now)
        funding[coin] = f
        print(coin, "Funding", len(f["rates"]), "Stunden, Lücken:", sum(r is None for r in f["rates"]))
    OUT_FUNDING.write_text("// Automatisch erzeugt von tools/fetch_dataset.py\nexport const FUNDING = " + json.dumps(funding, separators=(",", ":")) + ";\n")
    print("geschrieben:", OUT_FUNDING, OUT_FUNDING.stat().st_size // 1024, "KB")


def main():
    now = int(time.time() * 1000)
    series = {}
    for coin in COINS:
        for iv, ms in INTERVALS.items():
            rows = fetch(coin, iv, now - 5000 * ms, now)
            closed = [r for r in rows if r["T"] < now]
            candles = [[r["t"], num(r["o"]), num(r["h"]), num(r["l"]), num(r["c"]), num(r["v"])] for r in closed]
            series[f"{coin}_{iv}"] = {"coin": coin, "interval": iv, "candles": candles}
            print(coin, iv, len(candles), dt.datetime.fromtimestamp(candles[0][0] / 1000, dt.UTC), "->", dt.datetime.fromtimestamp(candles[-1][0] / 1000, dt.UTC))
            time.sleep(0.5)
    meta = {
        "exchange": "Hyperliquid",
        "contracts": {"BTC": "BTC-USD Perpetual (USDC)", "ETH": "ETH-USD Perpetual (USDC)"},
        "endpoint": API + " · candleSnapshot",
        "fetchedAt": now,
        "note": "Echte, abgeschlossene Kerzen. Felder: [Öffnungszeit ms UTC, Open, High, Low, Close, Volumen in Coin].",
    }
    OUT.write_text("// Automatisch erzeugt von tools/fetch_dataset.py – nicht von Hand ändern.\nexport const DATASET = " + json.dumps({"meta": meta, "series": series}, separators=(",", ":")) + ";\n")
    print("geschrieben:", OUT, OUT.stat().st_size // 1024, "KB")
    start = min(s["candles"][0][0] for s in series.values()) - 2 * 86_400_000
    funding = {"meta": {"source": "Hyperliquid fundingHistory (stündlich, Rate je Stunde)", "fetchedAt": now}}
    for coin in COINS:
        f = fetch_funding(coin, start, now)
        funding[coin] = f
        print(coin, "Funding", len(f["rates"]), "Stunden, Lücken:", sum(r is None for r in f["rates"]))
    OUT_FUNDING.write_text("// Automatisch erzeugt von tools/fetch_dataset.py\nexport const FUNDING = " + json.dumps(funding, separators=(",", ":")) + ";\n")
    print("geschrieben:", OUT_FUNDING, OUT_FUNDING.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    import sys
    main_funding_only() if "--funding-only" in sys.argv else main()
