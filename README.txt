深圳坪山山火案例 · 使用说明

1. 解压整个文件夹，用近期版本的 Edge、Chrome 或 Firefox 打开 index.html。地图和计算均可离线运行。
2. 在右侧选择坪山预设火点，或输入 WGS84 经纬度后点“重新计算”。也可以点“在地图上选火点”，再点击地图。
3. 设置候选点前 N 名、分区数（1–24）和排序方法，重新计算。系统按合格点数截取前 N 名，候选点不足时只建非空分区。
4. “分区明细”显示各区候选点数、论文公式的代入值、选出节点的排名和实际最大服务点数。点击排名可查看点位详情，地图会标亮相应点位。
5. “导入其他地区数据”接受进过预处理的 GIS CSV 或 ZIP。可以同时提供该地区的 OSM XML 底图。导入后先使用网格中心附近或起火参考区附近的火点，再按需修改。

GIS CSV 格式（UTF-8，WGS84，经度在前）
lon,lat,elevation_m,slope_deg,relief_m,land_code,road_dist_m,rail_dist_m

lon、lat 分别为经度和纬度，elevation_m 为米制高程，slope_deg 为坡度角，relief_m 为格内局部高差（m），land_code 为 ESA WorldCover 地表代码，road_dist_m、rail_dist_m 为最近道路、铁路距离（m）。CSV 应使用规则 UTM 网格的中心点，默认格长 50 m。导入 OSM 时，优先按 natural=wood 面筛选。仅有 GIS 网格时，可加 natural_forest 列（天然林为 1，其余为 0）；没有该列时用 WorldCover 代码 10（树木覆盖）近似森林范围，该类别也包括人工林。

ZIP 可包含一份网格 CSV（有多份 CSV 时，网格文件名中应含 grid）、roads*.geojson、railways*.geojson、possible_ignition_area.geojson、一个 .osm 文件，以及 sources_and_quality.json。道路与铁路为 WGS84 线图层，参考起火范围为 WGS84 面图层。sources_and_quality.json 可设 scene_name、cell_size_m 及 grid_projection（如 EPSG:32650）。坡度、地表和最近距离优先使用已准备好的 CSV 字段。GeoTIFF 附在原始坪山资料里，可用于重新制备 CSV。

坪山自带 48,614 个 50 m 网格，网格由 ZIP 内 CSV 转入网页。GIS 路铁图层来自 ZIP 中的两个 GeoJSON，OSM 地物和自然林地边界取自 map.osm。默认火点为 22.70375°N、114.40686°E。候选网格中心须距火点 2–5 km 并位于完整的 natural=wood 面内，含内环的多边形会扣除孔洞。map.osm 中关系 12661907 缺少两个内环成员，该面未参与筛选。火点移出网格时应导入对应地区数据，环带覆盖不足时网页显示覆盖比例。坡度上限采用论文的 20°，默认铁路缓冲 50 m 是本案例参数。

节点数量依据 Zhang 等（Fire 2026, 9, 321，第 13 页），公式（10）β = 1 + floor(T窗口 × N服务位 / t服务)，公式（11）Ks = min(4, max(1, ceil(ns / β)))。默认分别为 60 min、1 个机位、2.5 min，得到 β = 25。每区用三维距离为入选点选择代表节点，组合较大时通过迭代近似求解，服务关系按三维距离就近分配。β 与节点数上限用于估算数量，分配结果可在表中核对负载。

数据归属：Copernicus DEM GLO-30、ESA WorldCover 2021 v200、© OpenStreetMap contributors（ODbL），路铁快照由 Geofabrik 提取。原始数据包内附来源、质量说明和提取信息。
