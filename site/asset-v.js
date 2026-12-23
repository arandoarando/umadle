// Written by build.mjs (don't edit): ?v= stamps for models and animations rebuilt under the same
// name, so browsers and Cloudflare fetch the new file instead of a week-old cached copy.
// Keys are site paths; one ending in "/" stamps that whole folder.
const V = {
 "anims/": "5889e93c",
 "anims/emotes/": "e34f4677",
 "anims/emotes/victory/": "684ef8fc",
 "anims/tall/": "1422e77a",
 "anims/tall/emotes/": "2425fa98",
 "anims/tall/emotes/victory/": "eb0af660",
 "stages/eft-customs-2.glb": "02a019b0",
 "stages/eft-customs.glb": "7e9770ed",
 "stages/eft-factory-2.glb": "b9507241",
 "stages/eft-factory-3.glb": "1a7f8001",
 "stages/eft-factory.glb": "c3bc8e2e",
 "stages/eft-icebreaker.glb": "5874873e",
 "stages/eft-interchange-2.glb": "75d1af66",
 "stages/eft-interchange.glb": "89501ff8",
 "stages/eft-labs-2.glb": "5ef88fe2",
 "stages/eft-labs-3.glb": "5ea554c2",
 "stages/eft-labs.glb": "2a11fff2",
 "stages/eft-labyrinth-2.glb": "5496959e",
 "stages/eft-labyrinth-3.glb": "55c2c31c",
 "stages/eft-labyrinth.glb": "2930c04f",
 "stages/eft-lighthouse-2.glb": "4c39d819",
 "stages/eft-lighthouse-3.glb": "d4a89d0d",
 "stages/eft-lighthouse.glb": "b4e92d89",
 "stages/eft-reserve-2.glb": "b78311eb",
 "stages/eft-reserve.glb": "5547f1a3",
 "stages/eft-shoreline-2.glb": "0bbb24db",
 "stages/eft-shoreline-3.glb": "5f10aa9d",
 "stages/eft-shoreline.glb": "cc434241",
 "stages/eft-terminal-2.glb": "ed412903",
 "stages/eft-terminal.glb": "3ba25123",
 "stages/gm-gtaiv-broker-bridge.glb": "f4babe70",
 "stages/gm-gtaiv-hove-beach.glb": "fde1bb62",
 "stages/gm-gtaiv-middle-park.glb": "bcaa96a4",
 "stages/gm-gtaiv-star-junction.glb": "7cfb8543",
 "stages/gm-jsrf-garage-v3b-2.glb": "3a513ae4",
 "stages/gm-jsrf-garage-v3b.glb": "6f60fedc",
 "stages/gm-jsrf-shibuya-v1-2.glb": "d3887bfa",
 "stages/gm-jsrf-shibuya-v1.glb": "6238878f",
 "stages/gm-nz-pentagon-2.glb": "dde1b372",
 "stages/gm-nz-pentagon-3.glb": "0a30e53e",
 "stages/gm-nz-pentagon.glb": "a462703a",
 "stages/gm-p3r-champsdefleurs-2.glb": "d3716372",
 "stages/gm-p3r-champsdefleurs.glb": "484fc1c5",
 "stages/gm-trade-minecraft-realms-2.glb": "ab45964c",
 "stages/gm-trade-minecraft-realms.glb": "1484ca38",
 "stages/gm-wyk-boreas-2.glb": "d2ad979c",
 "stages/gm-wyk-boreas-3.glb": "d9619091",
 "stages/gm-wyk-boreas.glb": "d1d05a49",
 "stages/uma-clubhouse.glb": "dd67383a",
 "stages/uma-riverbank.glb": "8f10ec2e",
 "stages/uma-team-room.glb": "772dfb96",
 "tall/": "6471b9a2"
};

export function assetUrl(url) {
  const [file, query] = url.replace(/^\.\//, "").split("?");
  let key;
  try { key = decodeURIComponent(file); } catch { return url; }
  let v = V[key];
  for (let i = key.lastIndexOf("/"); !v && i > 0; i = key.lastIndexOf("/", i - 1)) v = V[key.slice(0, i + 1)];
  return v ? `${url}${query === undefined ? "?" : "&"}v=${v}` : url;
}
