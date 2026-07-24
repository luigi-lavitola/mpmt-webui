# mpmt-webui

Web dashboard and remote control for the [mpmt-mss](../mpmt-mss) RPC service.
It talks to the mss JSON-RPC server (the same one `mss_cli.py` uses) via
`mssclient.py`, shows live channel status and sensor readings, lets you
enable/disable channels and set PMT voltages from the browser, and stores
every poll in a local SQLite database so you can look back at history.

## Setup

Requires [uv](https://docs.astral.sh/uv/). This project depends on
`mpmt-mss` as a local editable path dependency (`../mpmt-mss`), so the two
repos must sit side by side:

```
git/
├── mpmt-mss/
└── mpmt-webui/
```

```
uv sync
```

## Running

```
uv run mpmt-webui
```

Configuration is via environment variables (all optional):

| Variable                | Default                              | Meaning                                   |
|--------------------------|---------------------------------------|--------------------------------------------|
| `MSS_RPC_URL`            | `http://zynq:8000/rpc`               | mpmt-mss JSON-RPC endpoint                |
| `MSS_RPC_TIMEOUT`        | `10.0`                                | HTTP timeout (seconds)                    |
| `POLL_INTERVAL_SECONDS`  | `10`                                  | how often to poll sensors/channel status  |
| `ENABLE_POLLER`          | `1`                                   | set to `0` to disable the background poll |
| `DATABASE_URL`           | `sqlite:///.../src/instance/mpmt_webui.sqlite3` | SQLAlchemy database URL (Flask's instance folder, created next to the `mpmt_webui` package) |
| `SECRET_KEY`             | `dev`                                 | Flask secret key                          |
| `HOST` / `PORT`          | `0.0.0.0` / `5000`                    | bind address                              |
| `FLASK_DEBUG`            | `0`                                   | set to `1` for the Flask reloader/debugger|

Example:

```
MSS_RPC_URL=http://zynq:8000/rpc POLL_INTERVAL_SECONDS=5 uv run mpmt-webui
```

Then open http://localhost:5000/.

## Design notes

- The dashboard reads channel status and sensor readings from the database
  (filled in by a background poller thread), not directly from the RPC
  service on every page load — this keeps the page fast with multiple
  viewers and doesn't hammer the FEB with Modbus reads on every refresh.
- Control actions (enable/disable, power on/off, set voltage) call the RPC
  service directly, then trigger an immediate extra poll so the UI reflects
  the change without waiting for the next scheduled tick.
- `GET /api/status` — latest status of every defined channel (online or not)
- `GET /api/sensors` — latest sensor reading
- `GET /api/channel/<n>/history`, `GET /api/sensors/history` — stored history
  (`?limit=N`, default 100)
