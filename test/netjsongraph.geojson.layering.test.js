import L from "leaflet";
import NetJSONGraphRender from "../src/js/netjsongraph.render";
import {addPolygonOverlays, geojsonToNetjson} from "../src/js/netjsongraph.geojson";

// netjsongraph reads Leaflet from window, as in a browser
window.L = L;
const NetJSONGraph = require("../src/js/netjsongraph").default;

const square = (x, y, size) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
];

const polygon = (id, rings) => ({
  type: "Feature",
  id,
  geometry: {type: "Polygon", coordinates: rings},
  properties: {name: id},
});

const multiPolygon = (id, polygons) => ({
  type: "Feature",
  id,
  geometry: {type: "MultiPolygon", coordinates: polygons},
  properties: {name: id},
});

describe("geojsonToNetjson line length", () => {
  test("links keep the length of the whole original line", () => {
    const {links} = geojsonToNetjson({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0],
              [0, 1],
              [0, 2],
            ],
          },
          properties: {name: "line"},
        },
        {
          type: "Feature",
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [
                [10, 0],
                [10, 1],
              ],
              [
                [20, 0],
                [20, 3],
              ],
            ],
          },
          properties: {name: "multi"},
        },
      ],
    });
    const line = links.filter((l) => l.properties.name === "line");
    const multi = links.filter((l) => l.properties.name === "multi");
    expect(line).toHaveLength(2);
    // eslint-disable-next-line no-underscore-dangle
    line.forEach((l) => expect(l._featureLength).toBeCloseTo(2));
    expect(multi).toHaveLength(2);
    // eslint-disable-next-line no-underscore-dangle
    multi.forEach((l) => expect(l._featureLength).toBeCloseTo(4));
    line.forEach((l) => expect(l.properties).not.toHaveProperty("_featureLength"));
  });
});

describe("generateMapOption layering", () => {
  const self = {
    config: {
      mapOptions: {
        nodeConfig: {label: {}, emphasis: {}},
        linkConfig: {},
        baseOptions: {},
      },
      mapTileConfig: [{}],
      nodeCategories: [],
    },
    utils: {
      getNodeStyle: jest.fn(() => ({
        nodeEmphasisConfig: {},
        nodeStyleConfig: {},
      })),
      getLinkStyle: jest.fn(() => ({
        linkStyleConfig: {},
        linkEmphasisConfig: {},
      })),
      fastDeepCopy: (obj) => JSON.parse(JSON.stringify(obj)),
    },
  };
  const node = (id, lng, lat) => ({id, properties: {location: {lng, lat}}});

  test("points are drawn above lines", () => {
    const render = new NetJSONGraphRender();
    const option = render.generateMapOption({nodes: [], links: []}, self);
    const scatter = option.series.find((s) => s.type === "scatter");
    const lines = option.series.find((s) => s.type === "lines");
    expect(scatter.z).toBeGreaterThan(lines.z === undefined ? 2 : lines.z);
  });

  test("segments are ranked by the length of their original line", () => {
    const render = new NetJSONGraphRender();
    const option = render.generateMapOption(
      {
        nodes: [node("a", 0, 0), node("b", 1, 0), node("c", 0, 1), node("d", 3, 1)],
        links: [
          {source: "c", target: "d", _featureLength: 3},
          // A short segment of a long line
          {source: "a", target: "b", _featureLength: 50},
        ],
      },
      self,
    );
    const order = option.series
      .find((s) => s.type === "lines")
      .data.map((d) => d.link.source);
    expect(order).toEqual(["a", "c"]);
  });
});

describe("addPolygonOverlays layering and pointer priority", () => {
  let container;
  let map;
  let self;
  let zr;
  let nodes;

  const render = (features) => {
    self.originalGeoJSON = {type: "FeatureCollection", features};
    ({nodes} = geojsonToNetjson(self.originalGeoJSON));
    self.polygonDataIndices = new Map(nodes.map((node, index) => [node.id, index]));
    addPolygonOverlays(self, nodes);
  };
  // zrender positions are relative to the ECharts container, over the map
  const pointer = (type, lng, lat, target) => {
    const {x, y} = map.latLngToContainerPoint([lat, lng]);
    zr.trigger(type, {target, offsetX: x, offsetY: y, event: {}});
  };
  const clicked = () =>
    self.echartsClickHandler.mock.calls.map(([params]) => params.data.node.id);
  const tips = () =>
    self.echarts.dispatchAction.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type.endsWith("Tip"))
      .map((action) =>
        action.type === "showTip" ? nodes[action.dataIndex].id : "hideTip",
      );

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    // Leaflet only draws polygons within the map size
    jest.spyOn(container, "clientWidth", "get").mockReturnValue(1000);
    jest.spyOn(container, "clientHeight", "get").mockReturnValue(1000);
    map = L.map(container, {center: [0, 0], zoom: 5});
    const handlers = {};
    zr = {
      on: jest.fn((type, cb) => {
        handlers[type] = cb;
      }),
      off: jest.fn((type, cb) => {
        if (handlers[type] === cb) {
          delete handlers[type];
        }
      }),
      trigger: (type, event) => handlers[type] && handlers[type](event),
      setCursorStyle: jest.fn(),
      handlers,
    };
    self = {
      config: {geoOptions: {}, onClickElement: jest.fn()},
      echarts: {getZr: () => zr, dispatchAction: jest.fn()},
      echartsClickHandler: jest.fn(),
      utils: {},
      leaflet: map,
    };
  });

  afterEach(() => {
    map.remove();
    document.body.removeChild(container);
    jest.restoreAllMocks();
  });

  test("polygon pane is below the ECharts overlay pane", () => {
    render([polygon("p", [square(0, 0, 1)])]);
    expect(Number(map.getPane("njg-polygons").style.zIndex)).toBeLessThan(
      Number(map.getPane("overlayPane").style.zIndex || 400),
    );
  });

  test("larger polygons are drawn first, smaller ones on top", () => {
    render([
      polygon("small", [square(1, 1, 1)]),
      polygon("large", [square(0, 0, 10)]),
      polygon("medium", [square(0, 0, 5)]),
    ]);
    const layers = [];
    map.polygonGeoJSON.eachLayer((layer) => layers.push(layer));
    const layerOf = new Map(layers.map((layer) => [layer.getElement(), layer]));
    const order = [...map.getPane("njg-polygons").querySelectorAll("path")].map(
      (element) => layerOf.get(element).feature.id,
    );
    expect(order).toEqual(["large", "medium", "small"]);
  });

  test("holes count neither for clicks nor for the area", () => {
    const rect = [
      [0, 0],
      [3.5, 0],
      [3.5, 4],
      [0, 4],
      [0, 0],
    ];
    // The donut is 4x4 with a 2x2 hole: its area of 12 is below the 14 of the rect
    render([
      polygon("donut", [square(0, 0, 4), square(1, 1, 2)]),
      polygon("rect", [rect]),
    ]);
    pointer("click", 2, 2);
    pointer("click", 0.5, 0.5);
    expect(clicked()).toEqual(["polygon_rect", "polygon_donut"]);
  });

  test("hover is forwarded to the polygon under the cursor", () => {
    render([polygon("large", [square(0, 0, 10)]), polygon("small", [square(4, 4, 2)])]);
    pointer("mousemove", 1, 1);
    pointer("mousemove", 2, 2);
    pointer("mousemove", 5, 5);
    pointer("mousemove", 1, 1);
    zr.trigger("globalout", {event: {}});
    // ECharts hides the tip on each move, so it is shown again
    expect(tips()).toEqual([
      "polygon_large",
      "polygon_large",
      "hideTip",
      "polygon_small",
      "hideTip",
      "polygon_large",
      "hideTip",
    ]);
  });

  test("pointer cursor is shown only over a polygon", () => {
    render([polygon("p", [square(0, 0, 1)])]);
    pointer("mousemove", 0.5, 0.5);
    expect(zr.setCursorStyle).toHaveBeenCalledWith("pointer");
    zr.setCursorStyle.mockClear();
    pointer("mousemove", 5, 5);
    expect(zr.setCursorStyle).not.toHaveBeenCalled();
  });

  test("graph render removes the polygons and their handlers", () => {
    render([polygon("p", [square(0, 0, 1)])]);
    self.utils = {
      echartsSetOption: jest.fn(),
      generateGraphOption: jest.fn(),
      _propagateGraphZoom: jest.fn(),
      setupHashChangeHandler: jest.fn(),
    };
    self.event = {emit: jest.fn()};
    self.el = container;
    new NetJSONGraphRender().graphRender({nodes: [], links: []}, self);
    expect(map.polygonGeoJSON).toBeUndefined();
    expect(map.getPane("njg-polygons").querySelectorAll("path")).toHaveLength(0);
    expect(Object.keys(zr.handlers)).toEqual([]);
  });
});

describe("clicks on a rendered map", () => {
  let map;
  let clicks;

  // Wider than 850px, below which the tooltip is hidden
  beforeEach(() => {
    jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  });

  afterEach(() => {
    map.echarts.dispose();
    map.leaflet.remove();
    jest.restoreAllMocks();
  });

  const render = async (features, config = {}) => {
    clicks = [];
    map = new NetJSONGraph(
      {type: "FeatureCollection", features},
      {
        render: "map",
        svgRender: true,
        mapOptions: {center: [5, 5], zoom: 6},
        onClickElement: (type, data) => {
          const name = type === "link" ? data.properties.name : data.name || data.label;
          clicks.push([type, name]);
        },
        ...config,
      },
    );
    await new Promise((resolve) => {
      map.setConfig({onReady: resolve});
      map.render();
    });
  };
  // zrender positions are relative to the ECharts container, over the map
  const click = (lng, lat) => {
    const {x, y} = map.leaflet.latLngToContainerPoint([lat, lng]);
    ["mousedown", "mouseup", "click"].forEach((type) =>
      map.echarts
        .getZr()
        .handler.dispatch(type, {zrX: x, zrY: y, offsetX: x, offsetY: y, type}),
    );
  };
  const point = (name, coordinates) => ({
    type: "Feature",
    properties: {name},
    geometry: {type: "Point", coordinates},
  });
  const line = (name, coordinates) => ({
    type: "Feature",
    properties: {name},
    geometry: {type: "LineString", coordinates},
  });

  test("a point inside a polygon gets its clicks, the rest goes to the polygon", async () => {
    await render([polygon("area", [square(0, 0, 10)]), point("point", [5, 5])]);
    click(5, 5);
    click(2, 2);
    expect(clicks).toEqual([
      ["node", "point"],
      ["Feature", "area"],
    ]);
  });

  test("a line crossing a polygon gets its clicks inside and outside it", async () => {
    await render([
      polygon("area", [square(2, 2, 6)]),
      line("line", [
        [0, 5],
        [10, 5],
      ]),
    ]);
    click(5, 5);
    click(1, 5);
    click(5, 3);
    expect(clicks).toEqual([
      ["link", "line"],
      ["link", "line"],
      ["Feature", "area"],
    ]);
  });

  test("a smaller polygon inside a larger one gets its clicks", async () => {
    // The smaller polygon comes first in the data
    await render([
      polygon("small", [square(4, 4, 2)]),
      polygon("large", [square(0, 0, 10)]),
    ]);
    click(5, 5);
    click(8, 2);
    expect(clicks).toEqual([
      ["Feature", "small"],
      ["Feature", "large"],
    ]);
  });

  test("partially overlapping polygons: the smaller one gets the overlap", async () => {
    await render([
      polygon("large", [square(0, 0, 6)]),
      polygon("small", [square(4, 4, 4)]),
    ]);
    click(5, 5);
    click(1, 1);
    click(7, 7);
    expect(clicks).toEqual([
      ["Feature", "small"],
      ["Feature", "large"],
      ["Feature", "small"],
    ]);
  });

  test("overlapping lines: the shorter one gets the crossing", async () => {
    // The shorter line comes first in the data
    await render([
      line("short", [
        [5, 4],
        [5, 6],
      ]),
      line("long", [
        [0, 5],
        [10, 5],
      ]),
    ]);
    click(5, 5);
    click(2, 5);
    expect(clicks).toEqual([
      ["link", "short"],
      ["link", "long"],
    ]);
  });

  test("each part of a multipolygon gets its clicks over a larger polygon", async () => {
    await render([
      polygon("large", [square(0, 0, 10)]),
      multiPolygon("multi", [[square(1, 1, 2)], [square(6, 6, 2)]]),
    ]);
    click(2, 2);
    click(7, 7);
    click(5, 5);
    expect(clicks).toEqual([
      ["Feature", "multi"],
      ["Feature", "multi"],
      ["Feature", "large"],
    ]);
  });

  test("appended points and lines are layered with the existing data", async () => {
    await render([
      polygon("area", [square(0, 0, 10)]),
      line("long", [
        [0, 5],
        [10, 5],
      ]),
      line("short", [
        [8, 4],
        [8, 6],
      ]),
    ]);
    const node = (id, lng, lat) => ({
      id,
      label: id,
      properties: {location: {lng, lat}},
    });
    const link = (name, source, target) => ({source, target, properties: {name}});
    map.utils.appendData(
      {
        nodes: [
          node("a", 3, 4),
          node("b", 3, 6),
          node("c", 0, 4.5),
          node("d", 10, 4.5),
          node("point", 6, 5),
        ],
        links: [link("appended short", "a", "b"), link("appended long", "c", "d")],
      },
      map,
    );
    // ECharts draws appended data on its next frame
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    click(3, 5);
    click(8, 4.5);
    click(6, 5);
    click(1, 1);
    expect(clicks).toEqual([
      ["link", "appended short"],
      ["link", "short"],
      ["node", "point"],
      ["Feature", "area"],
    ]);
  });

  test("clicks follow the polygons after zooming", async () => {
    await render([
      polygon("large", [square(0, 0, 10)]),
      polygon("small", [square(4, 4, 2)]),
    ]);
    map.leaflet.setView([5, 5], 8, {animate: false});
    click(5.5, 5.5);
    click(3.5, 3.5);
    map.leaflet.setView([5, 5], 4, {animate: false});
    click(5, 5);
    click(1, 1);
    expect(clicks).toEqual([
      ["Feature", "small"],
      ["Feature", "large"],
      ["Feature", "small"],
      ["Feature", "large"],
    ]);
  });

  test("a clustered polygon gives way to the one below until it is shown again", async () => {
    // The point and the node of the small polygon form a cluster below zoom 7
    await render(
      [
        polygon("large", [square(0, 0, 10)]),
        polygon("small", [square(6, 6, 2)]),
        point("point", [7.2, 7.2]),
      ],
      {
        clustering: true,
        clusteringThreshold: 0,
        clusterRadius: 30,
        disableClusteringAtLevel: 7,
      },
    );
    click(6.3, 7.7);
    map.leaflet.setView([5, 5], 7, {animate: false});
    click(6.3, 7.7);
    map.leaflet.setView([5, 5], 6, {animate: false});
    click(6.3, 7.7);
    expect(clicks).toEqual([
      ["Feature", "large"],
      ["Feature", "small"],
      ["Feature", "large"],
    ]);
  });
});
