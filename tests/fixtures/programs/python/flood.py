import sys
chunk = b'x' * 4096
for _ in range(2048):
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    sys.stderr.buffer.write(chunk)
    sys.stderr.buffer.flush()
