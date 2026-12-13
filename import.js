"use strict";

const SceneFiles = (() => {
  const utf8 = new TextDecoder("utf-8");
  const zipLimit = 96 * 1024 * 1024;

  async function unzip(file) {
    if (file.size > zipLimit) throw new Error("ZIP 超过 96 MB，请先裁剪案例数据。");
    const data = await file.arrayBuffer();
    const view = new DataView(data);
    const uint16 = index => view.getUint16(index, true);
    const uint32 = index => view.getUint32(index, true);
    let end = data.byteLength - 22;
    while (end >= Math.max(0, data.byteLength - 65557) && (uint32(end) !== 0x06054b50 ||
      end + 22 + uint16(end + 20) !== data.byteLength)) end--;
    if (end < Math.max(0, data.byteLength - 65557)) throw new Error("ZIP 目录无效。");
    const entries = uint16(end + 10);
    if (uint16(end + 4) || uint16(end + 6) || entries > 2048) throw new Error("请选择普通的单卷 ZIP。");
    let offset = uint32(end + 16);
    let extracted = 0;
    const files = new Map();
    for (let i = 0; i < entries; i++) {
      if (offset + 46 > end || uint32(offset) !== 0x02014b50) throw new Error("ZIP 目录损坏。");
      const flags = uint16(offset + 8);
      const method = uint16(offset + 10);
      const length = uint32(offset + 20), original = uint32(offset + 24);
      const nameLength = uint16(offset + 28), extra = uint16(offset + 30), comment = uint16(offset + 32);
      const local = uint32(offset + 42);
      if (offset + 46 + nameLength + extra + comment > end) throw new Error("ZIP 文件目录截断。");
      const fullName = utf8.decode(new Uint8Array(data, offset + 46, nameLength));
      const name = fullName.split(/[\\/]/).at(-1).toLowerCase();
      offset += 46 + nameLength + extra + comment;
      if (fullName.includes("__MACOSX/") || !/(?:\.csv|\.geojson|\.osm|sources_and_quality\.json)$/.test(name)) continue;
      if (files.has(name)) throw new Error("ZIP 内有重复文件名：" + name);
      if ((flags & 1) || (method !== 0 && method !== 8)) throw new Error("ZIP 需使用无密码的存储或 Deflate 压缩。");
      if (local + 30 > end || uint32(local) !== 0x04034b50) throw new Error("ZIP 文件头无效。");
      const start = local + 30 + uint16(local + 26) + uint16(local + 28);
      if (start + length > end || original + extracted > zipLimit) throw new Error("ZIP 内容截断或解压后超过 96 MB。");
      const packed = new Uint8Array(data, start, length);
      let bytes = packed;
      if (method === 8) {
        const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        bytes = new Uint8Array(original);
        let cursor = 0;
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          if (cursor + part.value.length > original) {
            await reader.cancel();
            throw new Error("ZIP 文件大小与目录不符。");
          }
          bytes.set(part.value, cursor);
          cursor += part.value.length;
        }
        if (cursor !== original) throw new Error("ZIP 文件大小与目录不符。");
      }
      if (bytes.length !== original) throw new Error("ZIP 文件大小与目录不符。");
      extracted += original;
      files.set(name, utf8.decode(bytes));
    }
    return files;
  }

  const validPair = pair => Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1]) &&
    Math.abs(pair[0]) <= 180 && pair[1] >= -80 && pair[1] <= 84;

  const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];
  const isRing = ring => ring.length >= 4 && samePoint(ring[0], ring.at(-1));

  function stitchRings(paths) {
    const remaining = [...paths];
    const rings = [];
    while (remaining.length) {
      let chain = remaining.shift();
      while (!samePoint(chain[0], chain.at(-1))) {
        const point = chain.at(-1);
        const index = remaining.findIndex(path => !isRing(path) && (samePoint(path[0], point) || samePoint(path.at(-1), point)));
        if (index < 0) return null;
        const [next] = remaining.splice(index, 1);
        chain = [...chain, ...(samePoint(next[0], point) ? next : [...next].reverse()).slice(1)];
      }
      if (!isRing(chain)) return null;
      rings.push(chain);
    }
    return rings;
  }

  function ringBounds(ring) {
    return ring.reduce(([west, south, east, north], [lon, lat]) =>
      [Math.min(west, lon), Math.min(south, lat), Math.max(east, lon), Math.max(north, lat)],
    [Infinity, Infinity, -Infinity, -Infinity]);
  }

  function inRing(ring, bounds, lon, lat) {
    const [west, south, east, north] = bounds;
    if (lon < west || lon > east || lat < south || lat > north) return false;
    let inside = false;
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      const dx = bx - ax, dy = by - ay;
      if (dx === 0 && dy === 0) continue;
      const dot = (lon - ax) * dx + (lat - ay) * dy;
      if (dot >= 0 && dot <= dx * dx + dy * dy && Math.abs((lon - ax) * dy - (lat - ay) * dx) < 1e-12) return true;
      if ((ay > lat) !== (by > lat) && lon < ax + (lat - ay) * dx / dy) inside = !inside;
    }
    return inside;
  }

  function woodMask({ ways, standalone, relations }) {
    const memberWays = new Set();
    const areas = [], incomplete = [];
    const prepare = (id, ring) => ({ id, outer: ring, box: ringBounds(ring), holes: [] });
    for (const [id, members] of relations) {
      const key = "relation/" + id;
      for (const [role, ref] of members) if (role === "outer") memberWays.add(ref);
      if (members.some(([, ref]) => !Object.hasOwn(ways, ref))) {
        incomplete.push(key);
        continue;
      }
      const outer = stitchRings(members.filter(([role]) => role === "outer").map(([, ref]) => ways[ref]));
      const holes = stitchRings(members.filter(([role]) => role === "inner").map(([, ref]) => ways[ref]));
      if (!outer?.length || !holes) { incomplete.push(key); continue; }
      const pieces = outer.map(ring => prepare(key, ring));
      let complete = true;
      for (const hole of holes) {
        const containers = pieces.filter(area => inRing(area.outer, area.box, ...hole[0]));
        const boxArea = ({ box: [w, s, e, n] }) => (e - w) * (n - s);
        containers.sort((a, b) => boxArea(a) - boxArea(b));
        if (!containers.length) { complete = false; break; }
        containers[0].holes.push({ ring: hole, box: ringBounds(hole) });
      }
      if (complete) areas.push(...pieces);
      else incomplete.push(key);
    }
    for (const id of standalone) {
      if (memberWays.has(id)) continue;
      const path = ways[id];
      if (path && isRing(path)) areas.push(prepare("way/" + id, path));
      else incomplete.push("way/" + id);
    }
    function contains(lon, lat) {
      return areas.some(area => inRing(area.outer, area.box, lon, lat) &&
        !area.holes.some(hole => inRing(hole.ring, hole.box, lon, lat)));
    }
    return { areas, incomplete, contains };
  }

  function geojson(text, name) {
    const value = JSON.parse(text);
    if (value.type !== "FeatureCollection" || !Array.isArray(value.features)) throw new Error(name + " 需要是 WGS84 GeoJSON FeatureCollection。");
    return value;
  }

  function lines(document, rail) {
    return document.features.flatMap(({ geometry, properties }) => {
      if (!geometry) return [];
      const coords = geometry.type === "LineString" ? [geometry.coordinates] :
        geometry.type === "MultiLineString" ? geometry.coordinates : [];
      const style = rail ? "rail" : ["motorway", "trunk", "primary", "secondary"].includes(properties?.fclass) ? "major" : "road";
      return coords.filter(path => path.length > 1 && path.every(validPair)).map(path => [style, path]);
    });
  }

  function osm(text) {
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.querySelector("parsererror") || xml.documentElement.tagName !== "osm") throw new Error("无法读取 OSM XML。");
    const nodes = new Map();
    const labels = [];
    const tags = element => Object.fromEntries([...element.children].filter(child => child.tagName === "tag")
      .map(tag => [tag.getAttribute("k"), tag.getAttribute("v")]));
    for (const node of xml.getElementsByTagName("node")) {
      const ll = [Number(node.getAttribute("lon")), Number(node.getAttribute("lat"))];
      if (!node.hasAttribute("lon") || !node.hasAttribute("lat") || !validPair(ll)) continue;
      nodes.set(node.getAttribute("id"), ll);
      if (!node.children.length) continue;
      const t = tags(node);
      if (t.name && (["city", "town", "suburb", "village", "quarter", "neighbourhood"].includes(t.place) || t.natural === "peak")) {
        labels.push([...ll, t["name:zh"] || t.name]);
      }
    }
    const shape = [];
    const wood = { ways: Object.create(null), standalone: [], relations: [] };
    for (const way of xml.getElementsByTagName("way")) {
      const id = way.getAttribute("id");
      const t = tags(way);
      if (t.natural === "wood" && t.area !== "no") wood.standalone.push(id);
      const path = [...way.children].filter(child => child.tagName === "nd").map(nd => nodes.get(nd.getAttribute("ref")));
      if (path.length < 2 || path.some(point => !point)) continue;
      wood.ways[id] = path;
      const closed = path.length > 3 && path[0] === path.at(-1);
      let kind;
      if (closed && (t.natural === "water" || t.waterway === "riverbank")) kind = "water";
      else if (closed && (t.natural === "wood" || t.landuse === "forest" || t.leisure === "park")) kind = "green";
      else if (["rail", "subway", "light_rail", "tram", "narrow_gauge"].includes(t.railway)) kind = "rail";
      else if (t.waterway) kind = "stream";
      else if (t.highway) kind = ["motorway", "trunk", "primary", "secondary"].includes(t.highway) ? "major" : "road";
      if (kind) shape.push([kind, path]);
    }
    for (const rel of xml.getElementsByTagName("relation")) {
      const t = tags(rel);
      if (t.natural !== "wood" || t.type !== "multipolygon") continue;
      const members = [...rel.children].filter(child => child.tagName === "member")
        .map(member => [member.getAttribute("role") || "outer", member.getAttribute("type") === "way" ? member.getAttribute("ref") : null])
        .filter(([role]) => role === "outer" || role === "inner");
      wood.relations.push([rel.getAttribute("id"), members]);
    }
    return { shape, labels, wood };
  }

  async function importScene(file, osmFile) {
    if (file.size > zipLimit) throw new Error("数据文件超过 96 MB，请先裁剪案例区域。");
    const basename = file.name.replace(/\.(zip|csv)$/i, "");
    const files = file.name.toLowerCase().endsWith(".zip") ? await unzip(file) :
      new Map([[file.name.toLowerCase(), await file.text()]]);
    const csvs = [...files.keys()].filter(name => name.endsWith(".csv"));
    const gridName = csvs.find(name => /grid/.test(name)) || (csvs.length === 1 ? csvs[0] : "");
    if (!gridName) throw new Error("请提供一个 50 m GIS 网格 CSV，或包含它的 ZIP。");
    const meta = files.has("sources_and_quality.json") ? JSON.parse(files.get("sources_and_quality.json")) : {};
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error("sources_and_quality.json 必须为对象。");
    const road = [...files.keys()].find(name => /^roads.*\.geojson$/.test(name));
    const rail = [...files.keys()].find(name => /^railways.*\.geojson$/.test(name));
    const ignition = files.has("possible_ignition_area.geojson") ?
      geojson(files.get("possible_ignition_area.geojson"), "possible_ignition_area.geojson") : null;
    const inZip = [...files.keys()].find(name => name.endsWith(".osm"));
    if (osmFile?.size > zipLimit) throw new Error("OSM 文件超过 96 MB，请先裁剪案例区域。");
    const vector = osmFile ? osm(await osmFile.text()) : inZip ? osm(files.get(inZip)) : { shape: [], labels: [] };
    return {
      name: String(meta.scene_name || basename).slice(0, 80), csv: files.get(gridName), meta,
      roads: [...(road ? lines(geojson(files.get(road), road), false) : []),
        ...(rail ? lines(geojson(files.get(rail), rail), true) : [])],
      osm: vector.shape, labels: vector.labels, wood: vector.wood, ignition,
      source: file.name + (osmFile ? " · " + osmFile.name : inZip ? " · " + inZip : "")
    };
  }

  return { importScene, woodMask };
})();

if (typeof module !== "undefined") module.exports = SceneFiles;
