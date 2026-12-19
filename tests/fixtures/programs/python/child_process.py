import json
import os
import subprocess
import sys
child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
print(json.dumps({'parent_pid': os.getpid(), 'child_pid': child.pid}), flush=True)
child.wait()
