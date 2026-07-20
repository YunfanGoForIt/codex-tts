import sys
import winsound


def main() -> None:
    audio = sys.stdin.buffer.read()
    if not audio:
        raise RuntimeError("No WAV audio was provided on stdin")
    winsound.PlaySound(audio, winsound.SND_MEMORY)


if __name__ == "__main__":
    main()
