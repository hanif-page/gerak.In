import argparse
import os
import time
import serial

# Match these exact axis names to whatever you already used in Edge Impulse
AXES = ["ax", "ay", "az", "gx", "gy", "gz"]

def parse_sample(raw: bytes):
    parts = raw.decode("utf-8", errors="ignore").strip().split(",")
    if len(parts) != 6:
        return None
    try:
        return [float(x) for x in parts]
    except ValueError:
        return None

def next_index(out_dir: str, label: str) -> int:
    existing = [f for f in os.listdir(out_dir) if f.startswith(f"{label}.") and f.endswith(".csv")]
    nums = []
    for f in existing:
        try:
            nums.append(int(f.split(".")[1]))
        except (IndexError, ValueError):
            pass
    return max(nums, default=0) + 1

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--port", default="/dev/ttyACM0", help="Serial port (e.g. /dev/ttyACM0, /dev/ttyUSB0, COM3)")
    p.add_argument("--baud", type=int, default=115200)
    p.add_argument("--label", required=True, help="Class name: idle, jumping_jack, squat")
    p.add_argument("--count", type=int, default=20, help="Number of recordings")
    p.add_argument("--duration", type=float, default=10.0, help="Seconds per recording")
    p.add_argument("--rate", type=int, default=50, help="Sampling rate in Hz")
    p.add_argument("--rest", type=int, default=4, help="Countdown seconds before each clip")
    args = p.parse_args()

    out_dir = os.path.join("data", args.label)
    os.makedirs(out_dir, exist_ok=True)

    target_samples = int(args.duration * args.rate)
    dt_ms = int(round(1000 / args.rate))  # 20 ms for 50 Hz
    start_idx = next_index(out_dir, args.label)

    with serial.Serial(args.port, args.baud, timeout=1) as ser:
        time.sleep(2.0)  # Let ESP32 settle after port open
        for i in range(args.count):
            clip_num = start_idx + i
            print(f"\n[{i+1}/{args.count}] Prepare for '{args.label}' (clip #{clip_num})")
            for sec in range(args.rest, 0, -1):
                print(f"  Starting in {sec}...", end="\r", flush=True)
                time.sleep(1)

            # Clear buffered old data and drop one potentially partial line
            ser.reset_input_buffer()
            ser.readline()

            print("\a  >>> RECORDING NOW (10s) <<<     ")
            rows = []
            while len(rows) < target_samples:
                vals = parse_sample(ser.readline())
                if vals is not None:
                    rows.append(vals)

            filename = os.path.join(out_dir, f"{args.label}.{clip_num:02d}.csv")
            with open(filename, "w", encoding="utf-8") as f:
                f.write("timestamp," + ",".join(AXES) + "\n")
                for idx, vals in enumerate(rows):
                    f.write(f"{idx * dt_ms}," + ",".join(f"{v:.3f}" for v in vals) + "\n")

            print(f"\a  Saved {filename} ({len(rows)} samples)")

    print(f"\nDone! Recorded {args.count} clips into {out_dir}/")

if __name__ == "__main__":
    main()
