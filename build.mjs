// Сборка для Vercel: копирует статику в dist/, минифицирует JS и CSS, вставляет styles.css в index.html.
// Исходники в репозитории не меняются. Если шаг минификации падает, файл копируется как есть.
import { transform } from "esbuild";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "dist");

// Не попадает в dist: серверный код (api/ деплоится Vercel отдельно), служебные и секретные файлы.
const SKIP = new Set([
  "node_modules",
  ".git",
  ".github",
  ".vercel",
  "dist",
  "api",
  "build.mjs",
  "package.json",
  "package-lock.json",
  "vercel.json",
  ".gitignore",
  ".vercelignore",
]);
const skip = (name) => SKIP.has(name) || name.startsWith(".env");

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

// Фото игроков на странице занимают до ~200 px, поэтому 300 px хватает и для телефонов с плотным экраном.
const PRO_PHOTO_WIDTH = 360;

const kb = (bytes) => (bytes / 1024).toFixed(1) + " KiB";
let savedTotal = 0;

async function minifyFile(file, loader) {
  const source = await readFile(file, "utf8");
  try {
    // Без bundle и без format: имена верхнего уровня не переименовываются,
    // поэтому глобальные функции (onclick, window.*) продолжают работать.
    const { code } = await transform(source, {
      loader,
      minify: true,
      target: "es2020",
      legalComments: "none",
    });
    await writeFile(file, code);
    savedTotal += Buffer.byteLength(source) - Buffer.byteLength(code);
    console.log(
      `min  ${path.relative(OUT, file)}  ${kb(Buffer.byteLength(source))} -> ${kb(Buffer.byteLength(code))}`,
    );
    return code;
  } catch (error) {
    console.warn(
      `WARN ${path.relative(OUT, file)} left as is: ${error.message.split("\n")[0]}`,
    );
    return source;
  }
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const entry of await readdir(ROOT)) {
  if (skip(entry)) continue;
  await cp(path.join(ROOT, entry), path.join(OUT, entry), { recursive: true });
}

const files = await walk(OUT);
let mainCss = "";
for (const file of files) {
  if (file.endsWith(".min.js")) continue;
  if (file.endsWith(".js")) await minifyFile(file, "js");
  else if (file.endsWith(".css")) {
    const code = await minifyFile(file, "css");
    if (file.endsWith(path.join("app", "styles.css"))) mainCss = code;
  }
}

// Фото игроков: уменьшаем копии в dist/, оригиналы в репозитории не меняются.
try {
  const { default: sharp } = await import("sharp");
  const photos = files.filter((f) =>
    /[\\/]images[\\/]pros[\\/][^\\/]+\.webp$/i.test(f),
  );
  for (const file of photos) {
    try {
      const input = await readFile(file);
      const output = await sharp(input)
        .resize({ width: PRO_PHOTO_WIDTH, withoutEnlargement: true })
        .webp({ quality: 80, effort: 6 })
        .toBuffer();
      if (output.length < input.length) {
        await writeFile(file, output);
        savedTotal += input.length - output.length;
        console.log(
          `img  ${path.relative(OUT, file)}  ${kb(input.length)} -> ${kb(output.length)}`,
        );
      }
    } catch (error) {
      console.warn(
        `WARN ${path.relative(OUT, file)} left as is: ${error.message.split("\n")[0]}`,
      );
    }
  }
} catch (error) {
  console.warn(`WARN images left as is: ${error.message.split("\n")[0]}`);
}

// styles.css блокирует отрисовку отдельным запросом: кладём его прямо в index.html.
const indexPath = path.join(OUT, "index.html");
const html = await readFile(indexPath, "utf8");
const linkRe =
  /<link\s+rel="stylesheet"\s+href="\/app\/styles\.css[^"]*"\s*\/?>/;
if (mainCss && linkRe.test(html)) {
  await writeFile(
    indexPath,
    html.replace(linkRe, () => `<style>${mainCss}</style>`),
  );
  console.log("inline app/styles.css -> index.html");
} else {
  console.warn(
    "WARN styles.css link not found in index.html, CSS left as a separate file",
  );
}
console.log(`done, saved ${kb(savedTotal)} before compression`);
