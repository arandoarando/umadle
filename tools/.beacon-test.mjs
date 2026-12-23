import puppeteer from "./render-worker/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js";
const mode = process.argv[2];
const browser = await puppeteer.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on("request", async r => {
  const u = r.url();
  if (u.includes("cloudflareinsights")) return r.abort();
  if (mode === "own" && u.includes("/camera-motion.js")) return r.abort();
  if (u.endsWith("/uma/") && r.resourceType() === "document") {
    const html = await (await fetch(u)).text();
    return r.respond({ status: 200, contentType: "text/html", body: html.replace("</head>", '<script defer src="https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092"></script></head>') });
  }
  if (mode === "beacon" && /\.js\?v=/.test(u)) await new Promise(res => setTimeout(res, 7000));
  r.continue();
});
await page.goto("https://arando.uk/uma/", { waitUntil: "domcontentloaded" });
await new Promise(r => setTimeout(r, 6500));
console.log(mode, await page.evaluate(() => ({ card: !document.getElementById("load-stuck").hidden, text: document.querySelector("#load-stuck p").textContent, ready: document.body.classList.contains("ready") })));
await browser.close();
