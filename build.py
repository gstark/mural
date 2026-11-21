import gzip
import os
import shutil
Import("env")

def run(cmd):
    # A failed step must stop the build. Otherwise the web UI ships without its worker and
    # every render fails in the browser.
    if env.Execute(cmd):
        print(f"build.py: '{cmd}' failed. Run 'npm install' in worker/ and ui/ first.")
        env.Exit(1)


print("Transpiling TS worker code")
run("rm -rf data/www")
currentPath = os.getcwd()

os.chdir('./worker')
run("npm run build")
if not os.path.exists("../data/www/worker/"):
    os.makedirs("../data/www/worker/")
run("cp dist_packed/main.js ../data/www/worker/worker.js")
run("cp dist_packed/oneline.js ../data/www/worker/oneline.js")
run("cp dist_packed/oneline.wasm ../data/www/worker/oneline.wasm")
os.chdir(currentPath)

print("Building React UI")
os.chdir('./ui')
run("npm run build")
os.chdir(currentPath)

print("Gzip compressing static assets")
for dirpath, _, filenames in os.walk("data/www"):
    for filename in filenames:
        src = os.path.join(dirpath, filename)
        dst = src + ".gz"
        with open(src, "rb") as f_in, gzip.open(dst, "wb", compresslevel=9) as f_out:
            shutil.copyfileobj(f_in, f_out)
        os.remove(src)