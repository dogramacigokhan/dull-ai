import "@xyflow/react/dist/base.css";
import "./graph.css";
import type { ModelOption } from "@shared/types";
import {
  getBezierPath,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  useStore,
  type Edge,
  type EdgeProps,
  type FitViewOptions,
} from "@xyflow/react";
import { useEffect, useMemo } from "react";
import { extTaskParts } from "@/ext";
import { useAppState, useMachines } from "@/lib/state";
import { HubNode, MachineNode, type HubFlowNode, type MachineFlowNode } from "./ComputerNodes";
import {
  AgentNode,
  FleetNode,
  ProjectNode,
  TaskNode,
  type AgentFlowNode,
  type FleetFlowNode,
  type ProjectFlowNode,
  type TaskFlowNode,
} from "./GraphNodes";
import { layoutGraph, modelLabel, type LayoutNode, type LiveGroups, type LiveTone } from "./model";

type LiveFlowEdge = Edge<{ tone: LiveTone; live: boolean }, "live">;
type FlowNode =
  HubFlowNode | MachineFlowNode | ProjectFlowNode | TaskFlowNode | AgentFlowNode | FleetFlowNode;

/** A curved edge in its tone; running work gets a travelling-dash overlay (CSS, stops on reduced motion). */
function LiveEdge({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<LiveFlowEdge>) {
  const [path] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  return (
    <>
      <path d={path} className="live-edge" data-live-tone={data?.tone} />
      {data?.live && <path d={path} className="live-edge-flow" />}
    </>
  );
}

// Identity matters to React Flow: module-level constants.
const nodeTypes = {
  hub: HubNode,
  machine: MachineNode,
  project: ProjectNode,
  task: TaskNode,
  agent: AgentNode,
  fleet: FleetNode,
};
const edgeTypes = { live: LiveEdge };
const PAD = 16;
/** Below this the node text gets too small to read: narrower screens scroll the graph sideways instead. */
const MIN_READABLE_ZOOM = 0.75;
const FIT: FitViewOptions = { padding: `${PAD}px`, maxZoom: 1, minZoom: 0.2 };
const NO_MODELS: ModelOption[] = [];
const NO_TASKS: string[] = [];

/** The plain alias for a graph chip ("Opus"), not the full option label. */
const shortModel = (model: string, options: ModelOption[]) => modelLabel(model, options).split(" ")[0] ?? "";

/**
 * React Flow sets `pointer-events: none` on a node that isn't selectable or draggable and has no node handlers (our
 * static canvas), which kills the links and buttons inside it; a node's own style wins over that. Touch still scrolls
 * the page: nodes sit inside the pane, whose touch-action graph.css sets to auto.
 */
const CLICKABLE = { pointerEvents: "all" } as const;

function toFlowNode(
  n: LayoutNode,
  selectedTaskId: string | null,
  now: Date,
  models: ModelOption[],
): FlowNode {
  const base = { id: n.id, position: { x: n.x, y: n.y }, style: CLICKABLE };
  switch (n.type) {
    case "hub":
      return { ...base, type: "hub", data: {} };
    case "machine":
      return { ...base, type: "machine", data: { machineId: n.machineId } };
    case "project":
      return { ...base, type: "project", data: { group: n.group } };
    case "task":
      return {
        ...base,
        type: "task",
        data: { item: n.item, selected: n.item.task.id === selectedTaskId, now },
      };
    case "agent":
      return { ...base, type: "agent", data: { agent: n.agent, model: shortModel(n.agent.model, models) } };
    case "fleet":
      return { ...base, type: "fleet", data: { job: n.job, taskId: n.taskId } };
  }
}

/** The canvas is static, so re-fitting whenever its size or the content's size changes is safe. */
function FitOnResize({ width, height }: { width: number; height: number }) {
  const { fitView } = useReactFlow();
  const paneW = useStore((s) => s.width);
  const paneH = useStore((s) => s.height);
  const ready = useNodesInitialized();
  useEffect(() => {
    if (ready) void fitView(FIT);
  }, [fitView, ready, paneW, paneH, width, height]);
  return null;
}

/**
 * The dashboard graph (always ≥1200px, the owner's pick on narrower screens): a full-bleed, static React Flow
 * canvas — computers (this PC's hub, the paired machines under it) → active projects → task coordinators →
 * sub-agents and integration jobs — laid out by model.layoutGraph. Task nodes open the node panel (?task=id).
 * The box keeps the layout's aspect ratio, never scales above 1 nor below MIN_READABLE_ZOOM: past that it scrolls
 * sideways (phones).
 */
export function LiveGraph({
  groups,
  selectedTaskId,
  now,
}: {
  groups: LiveGroups;
  selectedTaskId: string | null;
  now: Date;
}) {
  const models = useAppState((s) => s.models).data ?? NO_MODELS;
  const machines = useMachines();
  // the tasks an extension shows a notice line on (their nodes are taller); the select's result keeps its identity
  const noticed =
    useAppState((s) => s.tasks.filter((t) => extTaskParts(t, s).notice).map((t) => t.id)).data ?? NO_TASKS;
  const layout = useMemo(() => layoutGraph(groups, machines, noticed), [groups, machines, noticed]);
  const nodes = useMemo(
    () => layout.nodes.map((n) => toFlowNode(n, selectedTaskId, now, models)),
    [layout, selectedTaskId, now, models],
  );
  const edges = useMemo(
    (): LiveFlowEdge[] =>
      layout.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
        type: "live",
        data: { tone: e.tone, live: e.live },
      })),
    [layout.edges],
  );
  const boxW = layout.width + 2 * PAD;
  const boxH = layout.height + 2 * PAD;

  return (
    <div
      role="group"
      aria-label="Live work: computers, projects, tasks, sub-agents and integration jobs"
      className="live-graph relative -mx-(--gutter)"
    >
      <div className="scrollbar-none overflow-x-auto overflow-y-hidden px-(--gutter)">
        <div
          className="relative mx-auto"
          style={{
            aspectRatio: `${boxW} / ${boxH}`,
            width: `max(100%, ${Math.round(boxW * MIN_READABLE_ZOOM)}px)`,
            maxWidth: boxW,
            maxHeight: boxH,
          }}
        >
          <ReactFlow<FlowNode, LiveFlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={FIT}
            minZoom={0.2}
            maxZoom={1}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            panOnDrag={false}
            panOnScroll={false}
            zoomOnScroll={false}
            zoomOnPinch={false}
            zoomOnDoubleClick={false}
            preventScrolling={false}
            proOptions={{ hideAttribution: true }}
          >
            <FitOnResize width={layout.width} height={layout.height} />
          </ReactFlow>
        </div>
      </div>
    </div>
  );
}
