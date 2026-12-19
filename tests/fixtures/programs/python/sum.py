import sys
data = list(map(int, sys.stdin.buffer.read().split()))
if data:
    n = data[0]
    print(sum(data[1:1 + n]))
