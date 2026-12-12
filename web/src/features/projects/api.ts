import type { Project } from "@shared/types";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";

// Project mutations; results arrive through SSE ("project", "project_deleted").

/**
 * Reads a folder like an agent would (CLAUDE.md, skills, agents, MCP). No model call; the server stores the result
 * on the project with that folder (SSE "project"), or on the project added right after.
 */
export const useInspectProject = () =>
  useMutation({ mutationFn: (path: string) => api.inspectProject(path), meta: { silent: true } });

export const useCreateProject = () =>
  useMutation({ mutationFn: (body: Partial<Project>) => api.createProject(body) });

export const useUpdateProject = (projectId: string) =>
  useMutation({ mutationFn: (patch: Partial<Project>) => api.updateProject(projectId, patch) });

/** Errors show inline in the edit form (e.g. the Dull project itself, or running tasks). */
export const useDeleteProject = (projectId: string) =>
  useMutation({ mutationFn: () => api.deleteProject(projectId), meta: { silent: true } });
