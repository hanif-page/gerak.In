#!/usr/bin/env python3
"""Inspect and plot an Edge Impulse Data Forwarder JSON recording."""

import argparse
import json
import math
import statistics
import sys
from pathlib import Path


CHANNELS = ("ax", "ay", "az", "gx", "gy", "gz")
DISPLAY_NAMES = (
    "Accel X (m/s²)",
    "Accel Y (m/s²)",
    "Accel Z (m/s²)",
    "Gyro X (rad/s)",
    "Gyro Y (rad/s)",
    "Gyro Z (rad/s)",
)
GRAVITY = 9.80665


def main():
    default_file = Path(__file__).parent / "Datasets/idle.79e6gmh2.json"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "json_file", nargs="?", type=Path, default=default_file,
        help="recording JSON (default: the idle recording in Datasets/)",
    )
    parser.add_argument("--save", type=Path, help="save the plot to this image path")
    parser.add_argument(
        "--check-only", action="store_true",
        help="print the data checks without opening a plot window",
    )
    args = parser.parse_args()

    try:
        document = json.loads(args.json_file.read_text(encoding="utf-8"))
        payload = document["payload"]
        values = payload["values"]
        sensors = payload["sensors"]
        interval_ms = float(payload["interval_ms"])
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        print(f"Could not read an Edge Impulse recording: {exc}", file=sys.stderr)
        return 2

    print(f"File: {args.json_file}")
    print(f"Device: {payload.get('device_name', 'unknown')} ({payload.get('device_type', 'unknown')})")
    print(f"Declared sample interval: {interval_ms:g} ms ({1000 / interval_ms:g} Hz)")
    print("Declared sensor units:", ", ".join(f"{s.get('name')}: {s.get('units', 'unknown')}" for s in sensors))

    errors = []
    warnings = []
    sensor_names = [sensor.get("name") for sensor in sensors]
    if sensor_names != list(CHANNELS):
        warnings.append(f"Expected channels {CHANNELS}; JSON declares {sensor_names}.")
    if any(sensor.get("units") in (None, "N/A", "") for sensor in sensors):
        warnings.append(
            "The JSON labels units as N/A. The firmware converts acceleration to m/s² "
            "and gyro to rad/s; this is missing metadata, not proof the values are invalid."
        )
    if interval_ms <= 0:
        errors.append("Sample interval must be positive.")

    valid_rows = []
    bad_rows = []
    for index, row in enumerate(values):
        if (
            not isinstance(row, list)
            or len(row) != 6
            or any(not isinstance(value, (int, float)) or not math.isfinite(value) for value in row)
        ):
            bad_rows.append(index)
        else:
            valid_rows.append([float(value) for value in row])

    print(f"Rows: {len(values)}; valid six-number rows: {len(valid_rows)}")
    duration_s = len(values) * interval_ms / 1000.0
    print(f"Nominal recording duration: {duration_s:.2f} s")
    if bad_rows:
        errors.append(f"Found {len(bad_rows)} malformed/non-finite row(s), first at row {bad_rows[0]}.")

    if abs(interval_ms - 20.0) > 0.1:
        warnings.append("The interval differs from the firmware's nominal 20 ms (50 Hz).")

    if valid_rows:
        print("\nPer-channel statistics (min, max, mean, population stdev):")
        for index, name in enumerate(CHANNELS):
            column = [row[index] for row in valid_rows]
            print(
                f"  {name}: {min(column): .4f}, {max(column): .4f}, "
                f"{statistics.fmean(column): .4f}, {statistics.pstdev(column): .4f}"
            )

        accel_magnitudes = [math.sqrt(sum(row[i] ** 2 for i in range(3))) for row in valid_rows]
        gyro_magnitudes = [math.sqrt(sum(row[i] ** 2 for i in range(3, 6))) for row in valid_rows]
        accel_mean = statistics.fmean(accel_magnitudes)
        print(
            f"\nAcceleration magnitude (expected near gravity for a still sensor): "
            f"mean={accel_mean:.3f}, min={min(accel_magnitudes):.3f}, "
            f"max={max(accel_magnitudes):.3f} m/s²"
        )
        print(
            f"Gyroscope magnitude: mean={statistics.fmean(gyro_magnitudes):.4f}, "
            f"max={max(gyro_magnitudes):.4f} rad/s"
        )
        if not (0.9 * GRAVITY <= accel_mean <= 1.1 * GRAVITY):
            warnings.append(
                "Mean acceleration magnitude is over 10% away from 9.81 m/s². "
                "Check that the watch was still, the sensor range/scaling match, and the data is in SI units."
            )
        if all(statistics.pstdev(row[i] for row in valid_rows) < 1e-6 for i in range(6)):
            warnings.append("All channels are effectively constant; check sensor wiring/data acquisition.")

        print("\nFirst 5 rows (ax, ay, az, gx, gy, gz):")
        for row in valid_rows[:5]:
            print("  " + ", ".join(f"{value:.3f}" for value in row))

    if errors:
        print("\nERRORS:")
        for message in errors:
            print(f"  - {message}")
    if warnings:
        print("\nWARNINGS / checks to review:")
        for message in warnings:
            print(f"  - {message}")
    if not errors and not warnings:
        print("\nBasic structure and plausibility checks passed.")
    elif not errors:
        print("\nBasic structure is valid; review the warnings above.")

    if errors or args.check_only:
        return 1 if errors else 0

    try:
        import matplotlib.pyplot as plt
    except ImportError:
        print("Install matplotlib with: python3 -m pip install matplotlib", file=sys.stderr)
        return 2

    times_s = [index * interval_ms / 1000.0 for index in range(len(valid_rows))]
    fig, axes = plt.subplots(7, 1, figsize=(12, 13), sharex=True)
    fig.suptitle(f"{args.json_file.name} — {len(valid_rows)} samples at {1000 / interval_ms:g} Hz")

    for index, axis in enumerate(axes[:6]):
        axis.plot(times_s, [row[index] for row in valid_rows], linewidth=0.8)
        axis.set_ylabel(DISPLAY_NAMES[index])
        axis.grid(True, alpha=0.3)

    accel_magnitudes = [math.sqrt(sum(row[i] ** 2 for i in range(3))) for row in valid_rows]
    axes[6].plot(times_s, accel_magnitudes, color="black", linewidth=0.8, label="|accel|")
    axes[6].axhline(GRAVITY, color="red", linestyle="--", linewidth=0.8, label="9.81 m/s² gravity")
    axes[6].set_ylabel("|accel| (m/s²)")
    axes[6].set_xlabel("Time from recording start (s)")
    axes[6].grid(True, alpha=0.3)
    axes[6].legend(loc="best")
    fig.tight_layout()

    if args.save:
        fig.savefig(args.save, dpi=150, bbox_inches="tight")
        print(f"Plot saved to: {args.save}")
    else:
        plt.show()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
