import Graph from 'graphology';
import Sigma, { DEFAULT_STYLES } from 'sigma';
import { edgeColors, nodeKinds } from '../../../site/assets/universe-data.js';

export function mountWebGL(container, data, { select, reset, unavailable }) {
  const graph = new Graph({ type: 'directed', multi: true, allowSelfLoops: false });
  for (const node of data.nodes) {
    graph.addNode(node.id, {
      x: node.x, y: -node.y, label: node.label,
      size: node.category === 'repo' ? 8 : 5,
      color: nodeKinds[node.category]?.[1] ?? '#a6b1c4',
    });
  }
  for (const [from, to, kind] of data.edges) {
    graph.addDirectedEdge(from, to, { kind, color: edgeColors[kind], size: 1 });
  }

  let visible = null;
  let selected = null;
  let relation = '';
  let neighborhood = new Set();
  // sigma 4: `styles` replace the defaults, so layer ours on top of DEFAULT_STYLES (positions,
  // colors, sizes from attributes; hovered nodes get a white backdrop and a forced label).
  const canvas = new Sigma(graph, container, {
    settings: {
      itemSizesReference: 'screen', // node/edge sizes in px, as in sigma 3
      labelRenderedSizeThreshold: 6,
      minCameraRatio: 0.10,
      maxCameraRatio: 2.5,
    },
    styles: {
      nodes: [
        DEFAULT_STYLES.nodes,
        { labelFont: 'system-ui, sans-serif', labelSize: 13, labelColor: '#eef2f7', cursor: 'pointer' },
        // dark text on the white hover backdrop; labelVisibility is also in DEFAULT_STYLES, kept explicit
        // because size-5 nodes sit under labelRenderedSizeThreshold and must still show a label on hover
        { whenState: 'isHovered', then: { labelColor: '#0d1118', labelVisibility: 'visible' } },
      ],
      edges: DEFAULT_STYLES.edges,
    },
    // Reducers return only what changes; sigma merges it into the computed display data.
    nodeReducer(id, display) {
      if (visible && !visible.has(id)) return { visibility: 'hidden' };
      if (id === selected) return { size: display.size + 3, labelVisibility: 'visible', depth: 'topNodes' };
      if (selected && !neighborhood.has(id)) return { color: '#3a485a' };
      return {};
    },
    edgeReducer(id, _display, attributes) {
      const [source, target] = graph.extremities(id);
      if (visible && (!visible.has(source) || !visible.has(target))) return { visibility: 'hidden' };
      if (relation && attributes.kind !== relation) return { visibility: 'hidden' };
      if (selected && source !== selected && target !== selected) return { color: '#354154' };
      if (selected) return { size: 2.5, depth: 'topEdges' };
      return {};
    },
  });
  canvas.on('clickNode', ({ node }) => select(node));
  canvas.on('clickStage', reset);
  canvas.on('webglContextLost', unavailable);

  const camera = canvas.getCamera();
  return {
    update(next) {
      visible = next.visible;
      selected = next.selected;
      relation = next.relation;
      neighborhood = selected ? new Set(graph.neighbors(selected)) : new Set();
      canvas.refresh();
    },
    zoom(factor) {
      const ratio = Math.max(0.10, Math.min(2.5, camera.getState().ratio * factor));
      camera.setState({ ratio });
    },
    focus(id) {
      const position = canvas.getNodeDisplayData(id);
      if (position) camera.setState({ x: position.x, y: position.y });
    },
    fit() {
      camera.setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
    },
    resize() {
      canvas.refresh();
    },
    destroy() {
      canvas.kill();
    },
  };
}
