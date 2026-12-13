"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const integer = new Intl.NumberFormat("zh-CN");
  const format = value => integer.format(value);
  const palette = ["#cba7ef", "#56c7b7", "#f0bd68", "#86baf3", "#f097a7", "#a6d77b", "#f8db8f", "#7ddeec",
    "#e4a3dd", "#a3b2ff", "#edaa77", "#82e0bc"];
  const color = sector => palette[sector - 1] || "hsl(" + ((sector * 137.508) % 360) + " 78% 65%)";
  const presets = {
    center: [114.40686, 22.70375],
    north: [114.418300, 22.709250],
    south: [114.419800, 22.704350]
  };
  const pageSize = 20;
  const methods = ["Min–Max CRITIC–TOPSIS", "秩百分位 CRITIC–TOPSIS", "熵权排序"];
  const indicators = ["坡度", "局部高差", "火点平面距离", "道路距离", "火点高差"];
  const state = {
    scene: null, calculated: null, view: "network", picking: false, page: 0, selected: null,
    reload: false, rankings: null, importing: false
  };

  const map = new DeploymentMap($("map"), {
    onFire(lon, lat) {
      if (state.importing) return;
      setCoordinates([lon, lat], "custom", true);
    },
    onSite(row) { selectSite(row.rank); }
  });

  function status(message, tone = "normal") {
    $("status").textContent = message;
    $("status").dataset.tone = tone;
  }

  function press(id, active) {
    $(id).setAttribute("aria-pressed", String(active));
  }

  function config() {
    for (const input of $("scenario").querySelectorAll("input")) {
      if (!input.validity.valid) {
        if (input.closest("details")) input.closest("details").open = true;
        input.reportValidity();
        throw new Error("请检查「" + input.labels[0].textContent + "」的取值。");
      }
    }
    const val = id => $(id).valueAsNumber;
    const top = val("top-n");
    if (!Number.isSafeInteger(top)) throw new Error("候选点前 N 名需为可计算的正整数。");
    return {
      lon: val("lon"), lat: val("lat"), top, count: val("sector-n"), method: Number($("ranking-method").value),
      window: val("window"), pads: val("pads"), service: val("service"), rail: val("rail")
    };
  }

  function optionStatus(result) {
    const { config, shortlist, eligible, deployment, coverage } = result;
    const messages = [];
    if (coverage < 1) messages.push("2–5 km 环带网格覆盖 " + (100 * coverage).toFixed(1) + "%，按已有网格计算。");
    const boundary = state.scene.forestBoundary;
    if (boundary?.incomplete.length) messages.push(boundary.incomplete.length + " 个 OSM 林地面因成员或边界不完整而未参与筛选。");
    if (boundary && !boundary.areas.length) messages.push("该 OSM 文件没有可用的 natural=wood 面。");
    if (!eligible) messages.push("该火点当前没有通过筛选的候选点。");
    else if (shortlist.length < config.top) messages.push("仅有 " + format(eligible) + " 个合格点，已全部使用。");
    if (deployment.sectors.length && deployment.sectors.length < config.count) {
      messages.push("入选点少于目标分区数，已建立 " + deployment.sectors.length + " 个非空分区。");
    }
    return [messages.join(" ") || "计算完成。可切换地图视图或点选候选点。", messages.length ? "warning" : "normal"];
  }

  function calculate(scene, input) {
    const fire = Wildfire.firePoint(scene.grid, input.lon, input.lat);
    const cache = state.rankings;
    const hash = [input.lon, input.lat, input.rail].join("/");
    const rankings = cache?.scene === scene && cache.hash === hash ? cache.rankings : Wildfire.rankings(scene.grid, fire, input.rail);
    const gridCoverage = cache?.scene === scene && cache.hash === hash ? cache.coverage : Wildfire.coverage(scene.grid, fire);
    const order = rankings.order[input.method];
    const shortlist = order.slice(0, input.top);
    const beta = Wildfire.capacity(input.window, input.pads, input.service);
    const deployment = Wildfire.deploy(shortlist, input.count, beta);
    state.rankings = { scene, hash, rankings, coverage: gridCoverage };
    return { config: input, fire, beta, rankings, eligible: order.length, shortlist, deployment, coverage: gridCoverage };
  }

  function apply(scene, input) {
    const result = calculate(scene, input);
    if (state.scene !== scene) {
      map.setScene(scene);
      state.scene = scene;
      $("page-title").textContent = scene.name;
      $("case-label").textContent = scene.grid.step + " m GIS 网格 · " + format(scene.grid.rows.length) + " 个网格";
      $("case-detail").textContent = scene.isBuiltin ? "默认火点 " + presets.center[1] + "°N，" + presets.center[0] + "°E" : "数据来自 " + scene.source;
      $("forest-mode").textContent = {
        osm: "当前以 OSM 的 natural=wood 面为边界，筛选落在面内的网格中心。",
        grid: "当前按 GIS 网格内的天然林标记筛选。",
        tree: "当前用 WorldCover 树木覆盖（代码 10）近似森林范围。该类别也包括人工林。"
      }[scene.grid.forestMode];
      $("map-credit").hidden = !(scene.osm.length || scene.roads.length || scene.forestBoundary?.areas.length);
      $("layer-osm").disabled = !(scene.osm.length || scene.forestBoundary?.areas.length);
      $("layer-gis").disabled = !scene.roads.length;
    }
    state.calculated = result;
    state.page = 0;
    state.selected = null;
    state.picking = false;
    render();
    status(...optionStatus(result));
  }

  function sceneFrom(data, builtin = false) {
    const polygons = data.ignition?.features.flatMap(({ geometry }) => {
      if (geometry?.type === "Polygon") return [geometry.coordinates[0]];
      if (geometry?.type === "MultiPolygon") return geometry.coordinates.map(polygon => polygon[0]);
      return [];
    }).filter(path => path?.length >= 4 && path.every(pair => Array.isArray(pair) &&
      Number.isFinite(pair[0]) && Number.isFinite(pair[1]) && Math.abs(pair[0]) <= 180 && pair[1] >= -80 && pair[1] <= 84)) || [];
    const forestBoundary = data.wood ? SceneFiles.woodMask(data.wood) : null;
    return { ...data, polygons, forestBoundary, isBuiltin: builtin, grid: Wildfire.readGrid(data.csv, data.meta, forestBoundary) };
  }

  function initialCoordinates(scene) {
    const { grid, polygons } = scene;
    const ring = polygons[0]?.slice(0, -1);
    if (ring?.length) {
      const center = ring.reduce(([x, y], p) => [x + p[0] / ring.length, y + p[1] / ring.length], [0, 0]);
      try {
        Wildfire.firePoint(grid, ...center);
        return center;
      } catch {
        // A reference polygon may extend beyond the imported grid.
      }
    }
    const x = (grid.x0 + grid.x1) / 2, y = (grid.y0 + grid.y1) / 2;
    const best = grid.rows.reduce((a, b) => (a.x - x) ** 2 + (a.y - y) ** 2 <= (b.x - x) ** 2 + (b.y - y) ** 2 ? a : b);
    return [best.lon, best.lat];
  }

  function writeCoordinates([lon, lat], preset) {
    $("lon").value = Number(lon.toFixed(7));
    $("lat").value = Number(lat.toFixed(7));
    $("preset").value = preset;
  }

  function markPreset() {
    const builtin = state.scene.isBuiltin;
    for (const option of $("preset").options) option.disabled = !builtin && option.value !== "custom";
  }

  function setCoordinates(coords, preset, update) {
    writeCoordinates(coords, preset);
    if (!update) return;
    try {
      apply(state.scene, config());
    } catch (error) {
      const { config } = state.calculated;
      const previousPreset = state.scene.isBuiltin ? Object.keys(presets).find(key =>
        presets[key][0] === config.lon && presets[key][1] === config.lat) || "custom" : "custom";
      writeCoordinates([config.lon, config.lat], previousPreset);
      status(error.message + " 当前地图仍显示上一次的计算。", "error");
    }
  }

  function tableRow(body, title, cells) {
    const row = body.insertRow();
    const first = document.createElement("th");
    first.scope = "row";
    if (title instanceof Node) first.append(title);
    else first.textContent = title;
    row.append(first);
    for (const value of cells) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    }
    return row;
  }

  function emptyTable(body, columns) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = "当前设置下没有可显示的结果。";
  }

  function sectorLabel(sector) {
    const span = document.createElement("span");
    const key = document.createElement("i");
    key.className = "sector-key";
    key.style.backgroundColor = color(sector);
    span.append(key, "分区 " + sector);
    return span;
  }

  function siteButton(rank, label = "#" + rank) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "site-link";
    button.textContent = label;
    button.setAttribute("aria-label", "查看排名第 " + rank + " 的点位");
    button.addEventListener("click", () => selectSite(rank));
    return button;
  }

  function renderSectors() {
    const { deployment, beta, config } = state.calculated;
    const sectors = deployment.sectors;
    $("formula-beta").textContent = "β = 1 + ⌊T窗口 × N服务位 / t服务⌋ = 1 + ⌊" +
      config.window + " × " + config.pads + " / " + config.service + "⌋ = " + beta;
    const note = "Top " + format(config.top) + " · 实际入选 " + format(deployment.sites.length) +
      " 点 · " + sectors.length + " 个分区";
    $("partition-info").textContent = sectors.length ? note + " · " +
      (deployment.fallback ? "触发中位数二分回退" : "平衡 k-means 分区") + " · 邻域修补 " + deployment.repaired + " 点" : note;
    const body = $("sector-data");
    body.replaceChildren();
    for (const sector of sectors) {
      const nodes = document.createElement("span");
      sector.nodes.forEach((node, i) => {
        if (i) nodes.append("、");
        nodes.append(siteButton(node.rank));
      });
      tableRow(body, sectorLabel(sector.id), [format(sector.n), "min(4, max(1, ⌈" +
        sector.n + " / " + beta + "⌉))", format(sector.k), nodes,
        format(sector.maxLoad) + (sector.maxLoad > beta ? "（超过 β）" : "")]);
    }
    if (!sectors.length) emptyTable(body, 6);
  }

  function selectSite(rank) {
    state.selected = rank;
    state.page = Math.floor((rank - 1) / pageSize);
    renderSites();
    renderMap();
  }

  function renderSites() {
    const { config, fire, deployment, eligible } = state.calculated;
    const sites = deployment.sites;
    $("rank-note").textContent = methods[config.method] + " · " + format(sites.length) + " / " +
      format(eligible) + " 个合格点。火点高程 " + fire.z.toFixed(1) + " m（" + fire.elevationMethod + "）。";
    $("page-number").textContent = sites.length ? (state.page + 1) + " / " + Math.ceil(sites.length / pageSize) : "0 / 0";
    $("prev").disabled = state.page === 0;
    $("next").disabled = (state.page + 1) * pageSize >= sites.length;
    const body = $("site-data");
    body.replaceChildren();
    for (const row of sites.slice(state.page * pageSize, (state.page + 1) * pageSize)) {
      const line = tableRow(body, siteButton(row.rank, "#" + row.rank + (row.isNode ? " ★" : "")),
        [row.score.toFixed(4), sectorLabel(row.sector), siteButton(row.node.rank), (row.distance / 1000).toFixed(3) + " km",
          row.lon.toFixed(6) + ", " + row.lat.toFixed(6)]);
      line.classList.toggle("current", row.rank === state.selected);
    }
    if (!sites.length) emptyTable(body, 6);
    const row = state.selected ? sites[state.selected - 1] : null;
    const details = $("site-details");
    details.replaceChildren();
    details.hidden = !row;
    if (row) {
      const text = document.createElement("strong");
      text.textContent = "#" + row.rank + (row.isNode ? " · 中转节点" : " · 候选起降点");
      details.append(text, "分区 " + row.sector + " · 高程 " + row.z.toFixed(1) + " m · 坡度 " +
        row.slope.toFixed(1) + "° · 局部高差 " + row.relief.toFixed(1) + " m · 距最近道路 " +
        row.road.toFixed(1) + " m · 距最近铁路 " + row.rail.toFixed(1) + " m · " +
        (row.isNode ? "服务 " + row.load + " 个候选点（含自身）" : "距服务节点 " + row.cost.toFixed(1) + " m（三维）"));
    }
  }

  function renderComparison() {
    const { shortlist, rankings } = state.calculated;
    const body = $("weight-data"), overlap = $("overlap-data");
    body.replaceChildren(); overlap.replaceChildren();
    for (const [i, name] of indicators.entries()) {
      tableRow(body, name, rankings.weights.map(weights => weights.length ? (weights[i] * 100).toFixed(2) + "%" : "—"));
    }
    const sets = rankings.order.map(rows => new Set(rows.slice(0, shortlist.length).map(row => row.id)));
    for (const [i, j, label] of [[0, 1, "CRITIC / 秩百分位"], [0, 2, "CRITIC / 熵权"], [1, 2, "秩百分位 / 熵权"]]) {
      let both = 0;
      sets[i].forEach(id => { if (sets[j].has(id)) both++; });
      tableRow(overlap, label, [format(both), shortlist.length ? (both / (2 * shortlist.length - both)).toFixed(3) : "—"]);
    }
  }

  function renderSorties() {
    const { fire, deployment, config } = state.calculated;
    const rows = Wildfire.sorties(deployment.sites, fire, state.reload, config.service);
    const body = $("metric-data");
    body.replaceChildren();
    rows.forEach(([name, count, ...metrics]) => tableRow(body, name, [format(count), ...metrics.map(value => value.toFixed(2))]));
    if (!rows.length) emptyTable(body, 5);
    press("reload-diff", !state.reload); press("reload-equal", state.reload);
    $("sortie-note").textContent = "载重速度 30 m/s，空载速度 50 m/s，投放耗时 1 min，每架次载荷 4 件。" +
      (state.reload ? "装载时间统一为 5 min。" : "普通点装载 10 min，中转点装载 " + config.service + " min。");
  }

  function legendItem(className, label, character = "") {
    const span = document.createElement("span");
    const key = document.createElement("i");
    key.className = "key " + className;
    key.textContent = character;
    span.append(key, label);
    return span;
  }

  function renderMap() {
    const { deployment, fire } = state.calculated;
    const legend = $("legend");
    const forestLabel = { osm: "OSM 自然林地边界", grid: "天然林网格", tree: "树木覆盖网格" };
    const elements = [legendItem("fire", "火点", "+"), legendItem("ring", "2–5 km 筛选环带"),
      legendItem("forest", forestLabel[state.scene.grid.forestMode])];
    if (state.view === "network") {
      elements.push(legendItem("star", "中转节点", "★"), ...deployment.sectors.map(sector => sectorLabel(sector.id)));
    } else elements.push(legendItem("spectrum", "排名由低到高"));
    legend.replaceChildren(...elements);
    press("network", state.view === "network");
    press("rank-view", state.view === "ranking");
    press("pick-fire", state.picking);
    $("pick-fire").textContent = state.picking ? "取消地图选点" : "在地图上选火点";
    $("layer-link").disabled = state.view !== "network";
    map.setOptions({
      fire, sites: deployment.sites, color, view: state.view, selected: state.selected, picking: state.picking,
      layerGIS: $("layer-gis").checked, layerOSM: $("layer-osm").checked, layerLink: $("layer-link").checked
    });
  }

  function render() {
    const { eligible, deployment } = state.calculated;
    $("candidate-count").textContent = format(deployment.sites.length) + " / " + format(eligible);
    $("relay-count").textContent = format(deployment.sectors.reduce((sum, sector) => sum + sector.k, 0)) +
      " / " + format(deployment.sectors.length);
    renderSectors();
    renderSites();
    renderComparison();
    renderSorties();
    renderMap();
    markPreset();
  }

  function reset() {
    const defaults = { "top-n": 100, "sector-n": 4, "ranking-method": 0, window: 60, pads: 1, service: 2.5, rail: 50 };
    Object.entries(defaults).forEach(([id, value]) => { $(id).value = value; });
    writeCoordinates(presets.center, "center");
    state.reload = false; state.view = "network";
    for (const id of ["layer-gis", "layer-osm", "layer-link"]) $(id).checked = true;
    $("import-form").reset();
    $("import-settings").open = false;
    apply(builtin, config());
    map.fit();
  }

  let builtin;
  try {
    builtin = sceneFrom({ ...window.PINGSHAN, name: "深圳坪山山火案例" }, true);
    reset();
  } catch (error) {
    status("坪山场景读取失败：" + error.message, "error");
    throw error;
  }

  $("scenario").addEventListener("submit", event => {
    event.preventDefault();
    if (state.importing) return;
    try { apply(state.scene, config()); }
    catch (error) { status(error.message + " 当前地图仍显示上一次的计算。", "error"); }
  });

  $("import-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (state.importing) return;
    state.importing = true;
    for (const id of ["load-scene", "calculate", "reset", "preset", "pick-fire"]) $(id).disabled = true;
    status("正在读取自定义 GIS 数据…");
    try {
      const data = await SceneFiles.importScene($("gis-file").files[0], $("osm-file").files[0]);
      const scene = sceneFrom(data);
      const coords = initialCoordinates(scene).map(value => Number(value.toFixed(7)));
      const input = { ...state.calculated.config, lon: coords[0], lat: coords[1] };
      apply(scene, input);
      writeCoordinates(coords, "custom");
      const settings = { "top-n": input.top, "sector-n": input.count, "ranking-method": input.method,
        window: input.window, pads: input.pads, service: input.service, rail: input.rail };
      Object.entries(settings).forEach(([id, value]) => { $(id).value = value; });
    } catch (error) {
      status("导入失败：" + error.message + " 当前场景保留。", "error");
    } finally {
      state.importing = false;
      for (const id of ["load-scene", "calculate", "reset", "preset", "pick-fire"]) $(id).disabled = false;
    }
  });

  $("reset").addEventListener("click", reset);
  $("preset").addEventListener("change", event => {
    const choice = event.target.value;
    if (presets[choice]) setCoordinates(presets[choice], choice, true);
    else $("lon").focus();
  });
  for (const id of ["lon", "lat"]) $(id).addEventListener("input", () => { $("preset").value = "custom"; });
  for (const [id, view] of [["network", "network"], ["rank-view", "ranking"]]) {
    $(id).addEventListener("click", () => { state.view = view; renderMap(); });
  }
  for (const [id, mode] of [["reload-diff", false], ["reload-equal", true]]) {
    $(id).addEventListener("click", () => { state.reload = mode; renderSorties(); });
  }
  for (const [id, movement] of [["prev", -1], ["next", 1]]) {
    $(id).addEventListener("click", () => { state.page += movement; renderSites(); });
  }
  for (const id of ["layer-gis", "layer-osm", "layer-link"]) $(id).addEventListener("change", renderMap);
  $("pick-fire").addEventListener("click", () => {
    state.picking = !state.picking;
    status(...(state.picking ? ["点击地图设置火点并计算，也可直接输入经纬度。"] : optionStatus(state.calculated)));
    renderMap();
  });
  $("zoom-in").addEventListener("click", () => map.magnify(1.35));
  $("zoom-out").addEventListener("click", () => map.magnify(1 / 1.35));
  $("fit-map").addEventListener("click", () => map.fit());
})();
