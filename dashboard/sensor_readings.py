"""Validate and store the garden's sensor readings in a local SQLite database."""

from contextlib import closing
from datetime import datetime, timedelta
import math
from pathlib import Path
import sqlite3


DEFAULT_DATABASE = Path.home() / ".backyard-dashboard" / "sensors.sqlite3"
METRICS = (
    "soilMoisture", "soilTemperature", "airTemperature", "humidity", "pressure",
    "co2", "voc", "pm1", "pm25", "pm4", "pm10",
)
COLUMNS = ", ".join(METRICS)
VPD_EXPRESSION = "air_vpd(airTemperature, humidity)"
HOUR_MS = 3600000


def air_vpd(temperature, humidity):
    if temperature is None or humidity is None or temperature <= -237.3 or not 0 <= humidity <= 100:
        return None
    # FAO-56 equation 11, with air temperature in Celsius and pressure in kPa.
    saturation = 0.6108 * math.exp(17.27 * temperature / (temperature + 237.3))
    return saturation * (1 - humidity / 100)


def parse_sample(packet):
    if not isinstance(packet, dict):
        raise ValueError("Send a JSON object.")
    identifiers = []
    for key in ("device_id", "sample_id"):
        value = packet.get(key)
        if not isinstance(value, str) or not 1 <= len(value) <= 64 or not value.isprintable() or value != value.strip():
            raise ValueError(f"{key} must be a non-empty string of up to 64 characters.")
        identifiers.append(value)

    try:
        measured_at = packet.get("measured_at", "")
        if measured_at.endswith("Z"):
            measured_at = measured_at[:-1] + "+00:00"
        timestamp = datetime.fromisoformat(measured_at)
        if timestamp.utcoffset() != timedelta(0) or not 1970 <= timestamp.year < 2100:
            raise ValueError
    except (AttributeError, TypeError, ValueError):
        raise ValueError("measured_at must be an ISO 8601 UTC timestamp.") from None

    readings = packet.get("readings")
    if not isinstance(readings, dict) or readings.keys() - set(METRICS):
        raise ValueError("readings must contain documented sensor fields.")
    values = []
    for key in METRICS:
        value = readings.get(key)
        if value is not None:
            if type(value) not in (int, float) or not -1_000_000 <= value <= 1_000_000 or not math.isfinite(value):
                raise ValueError(f"{key} must be a finite number or null.")
            if key in ("soilMoisture", "humidity") and not 0 <= value <= 100:
                raise ValueError(f"{key} must be between 0 and 100 percent.")
            if key not in ("soilTemperature", "airTemperature") and value < 0:
                raise ValueError(f"{key} must be non-negative.")
        values.append(value)
    if all(value is None for value in values):
        raise ValueError("Include at least one sensor measurement.")
    return (*identifiers, int(timestamp.timestamp() * 1000), *values)


def initialize(database):
    database.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(database)) as conn, conn:
        columns = ", ".join(f"{key} REAL" for key in METRICS)
        conn.execute(f"""
            CREATE TABLE IF NOT EXISTS sensor_samples (
                device_id TEXT NOT NULL, sample_id TEXT NOT NULL, timestamp INTEGER NOT NULL,
                {columns}, PRIMARY KEY (device_id, sample_id)
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS sensor_time ON sensor_samples(timestamp)")
        conn.execute("CREATE INDEX IF NOT EXISTS sensor_device_time ON sensor_samples(device_id, timestamp)")


def save(database, sample):
    placeholders = ", ".join("?" for _ in sample)
    with closing(sqlite3.connect(database)) as conn, conn:
        result = conn.execute(f"""
            INSERT INTO sensor_samples (device_id, sample_id, timestamp, {COLUMNS}) VALUES ({placeholders})
            ON CONFLICT (device_id, sample_id) DO NOTHING
        """, sample)
        return result.rowcount == 1


def history(database, since, hourly):
    if not database.is_file():
        return {"latest": None, "readings": []}
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.create_function("air_vpd", 2, air_vpd, deterministic=True)
        conn.execute("BEGIN")
        latest = conn.execute(f"""
            SELECT device_id, timestamp, {COLUMNS}, {VPD_EXPRESSION} AS vpd
            FROM sensor_samples ORDER BY timestamp DESC, rowid DESC LIMIT 1
        """).fetchone()
        if latest is None:
            return {"latest": None, "readings": []}

        if hourly:
            averages = ", ".join(f"AVG({key}) AS {key}, COUNT({key}) AS {key}Count" for key in METRICS)
            columns = (
                f"MIN(timestamp) AS timestamp, {averages}, "
                f"AVG({VPD_EXPRESSION}) AS vpd, COUNT({VPD_EXPRESSION}) AS vpdCount"
            )
            grouping = f"GROUP BY sensor_samples.timestamp / {HOUR_MS}"
        else:
            columns = f"timestamp, {COLUMNS}, {VPD_EXPRESSION} AS vpd"
            grouping = ""
        rows = conn.execute(f"""
            SELECT {columns} FROM sensor_samples WHERE device_id = ? AND timestamp >= ?
            {grouping} ORDER BY timestamp
        """, (latest["device_id"], since))
        return {"latest": dict(latest), "readings": [dict(row) for row in rows]}
