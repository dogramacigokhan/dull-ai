import type { Capability, GuardCheck, GuardConfig } from "@shared/types";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";

// Capabilities + credentials guard mutations; results arrive through SSE ("capability", "guard").

export const useCreateCapability = () =>
  useMutation({ mutationFn: (body: Partial<Capability> & { name: string }) => api.createCapability(body) });

export const useUpdateCapability = (capabilityId: string) =>
  useMutation({ mutationFn: (patch: Partial<Capability>) => api.updateCapability(capabilityId, patch) });

export const useDeleteCapability = (capabilityId: string) =>
  useMutation({ mutationFn: () => api.deleteCapability(capabilityId) });

/** Re-check path + version of one or more capabilities (where.exe + --version on the server). */
export const useDetect = () =>
  useMutation({ mutationFn: (ids: string[]) => Promise.all(ids.map((id) => api.detectCapability(id))) });

export const useUpdateGuard = () =>
  useMutation({ mutationFn: (patch: Partial<GuardConfig>) => api.updateGuard(patch) });

/** Dry-run the guard; the verdict is shown inline. */
export const useCheckGuard = () =>
  useMutation({ mutationFn: (body: GuardCheck) => api.checkGuard(body), meta: { silent: true } });
