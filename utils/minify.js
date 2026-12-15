import childProcess from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import util from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nop = () => {};
const execFile = util.promisify(childProcess.execFile);
const srcPath = path.join(__dirname, "..");

process.chdir(srcPath);
build().catch((err) => console.error(err));

async function build() {
  // Ensure the latest version of the cloud client is built
  await checkCloudChanged();
  await buildCloudClient();
  await minifyJS();
}

async function buildCloudClient() {
  const cloudDir = path.join(__dirname, "..", "src", "cloud");
  await execFile("npm", ["run", "build"], { cwd: cloudDir });
}

async function checkCloudChanged() {
  const paths = await getChangedPaths();
  if (paths.includes("src/cloud")) {
    console.warn(
      `WARNING: Cloud submodule is out of sync. May generate incorrect build files.`,
    );
  }
}

async function getChangedPaths() {
  const { stdout } = await execFile("git", ["status", "--porcelain"]);
  return stdout.split("\n")
    .filter((line) => line.startsWith(" M"))
    .map((line) => line.replace(" M ", ""));
}

async function minifyJS() {
  // Get the given js files
  const devHtml = await fsp.readFile("index.mustache", "utf8")

  var scriptsHtml = getDevScripts(devHtml),
    re = /text\/javascript" src="(.*)">/,
    match = scriptsHtml.match(re),
    srcFiles = [];

  while (match) {
    srcFiles.push(match[1]);
    scriptsHtml = scriptsHtml.substring(match.index + match[0].length);
    match = scriptsHtml.match(re);
  }

  const srcPath = path.join("dist", "app.js");
  const minPath = srcPath.replace(/\.js$/, ".min.js");
  await fsp.mkdir(path.dirname(srcPath)).catch(nop);
  await srcFiles.reduce(async (prevTask, file) => {
    await prevTask;
    await fsp.appendFile(srcPath, await fsp.readFile(file));
  }, unlinkFile(srcPath));
  try {
    await execFile(
      "google-closure-compiler",
      ["--js", srcPath, "--js_output_file", minPath],
    );
  } catch (err) {
    console.log(err)
    throw new Error("Unable to compile JS. Is the closure-compiler installed?");
  }

  const srcLength = (await fsp.readFile(srcPath, "utf8")).length;
  const minLength = (await fsp.readFile(minPath, "utf8")).length;
  console.log("output length:", srcLength);
  console.log("compression ratio:", 1 - (minLength / srcLength));
}

async function unlinkFile(path) {
  try {
    await fsp.unlink(path).catch(nop);
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw err;
    }
  }
}

/** @param {string} htmlString  */
function getDevScripts(htmlString) {
  const start = htmlString.indexOf("{{#IS_DEV_MODE}}");
  const end = htmlString.indexOf("{{/IS_DEV_MODE}}");
  return htmlString.slice(start, end);
}

/* eslint-enable no-console */
