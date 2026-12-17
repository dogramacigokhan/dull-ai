// The Claude accounts' calls and hooks, under /api/x/accounts: the accounts themselves (results arrive through SSE "ext":
// AppState.ext.accounts), a task's account (SSE "task") and a Main job's Stop. Nothing is written into the cache here.
import { ACCOUNTS_EXT } from "@shared/extensions/accounts/accounts";
import type {
  AccountPatch,
  AccountSwitchWhen,
  ClaudeAccount,
  CreateAccountBody,
} from "@shared/extensions/accounts/types";
import type { Task } from "@shared/types";
import { useMutation } from "@tanstack/react-query";
import type { MouseEvent } from "react";
import { toast } from "sonner";
import { ApiError, errorMessage, isUnauthorized, request } from "@/lib/api";
import { useAppState } from "@/lib/state";
import { accountsOf } from "./accounts";

const id = encodeURIComponent;
/** The extension's routes (request() adds /api). */
const X = `/x/${ACCOUNTS_EXT}`;

const api = {
  /** Prepares the folder (links to the main folder's shared entries), then reads the login. 400 names the problem. */
  createAccount: (body: CreateAccountBody) => request<ClaudeAccount>("POST", `${X}/accounts`, body),
  updateAccount: (accountId: string, patch: AccountPatch) =>
    request<ClaudeAccount>("PATCH", `${X}/accounts/${id(accountId)}`, patch),
  /** Reads the login again; changes no file (the add-account panel polls it). */
  accountStatus: (accountId: string) =>
    request<ClaudeAccount>("POST", `${X}/accounts/${id(accountId)}/status`),
  /** Check again: the login; extras also repair the shared links and copy main's MCP servers again. */
  checkAccount: (accountId: string) => request<ClaudeAccount>("POST", `${X}/accounts/${id(accountId)}/check`),
  /** Never touches the folder. 400 for main. */
  deleteAccount: (accountId: string) => request<void>("DELETE", `${X}/accounts/${id(accountId)}`),
  /** The owner's account pick: a named account pins the task and switches it at `when` (default next); "auto" unpins it. */
  switchAccount: (taskId: string, to: string, when?: AccountSwitchWhen) =>
    request<Task>("POST", `${X}/tasks/${id(taskId)}/account`, { to, ...(when ? { when } : {}) }),
  /** Cancel the pending switch (400 none). */
  cancelAccountSwitch: (taskId: string) => request<Task>("DELETE", `${X}/tasks/${id(taskId)}/account-switch`),
  /** A draft's pick (PATCH /api/tasks/:id ext.accounts): a named account pins it; null = Auto. */
  pinDraft: (taskId: string, accountId: string | null) =>
    request<Task>("PATCH", `/tasks/${id(taskId)}`, { ext: { [ACCOUNTS_EXT]: { accountId } } }),
  /** Stop a running Main job (404 when it isn't running). */
  stopMainJob: (taskId: string, jobId: string) =>
    request<void>("POST", `${X}/tasks/${id(taskId)}/main-jobs/${id(jobId)}/stop`),
};

const NONE: ClaudeAccount[] = [];

export const useAccounts = (): ClaudeAccount[] => useAppState(accountsOf).data ?? NONE;

/** Errors show inline in the add-account panel (a 400 names the problem). */
export const useCreateAccount = () =>
  useMutation({ mutationFn: (body: CreateAccountBody) => api.createAccount(body), meta: { silent: true } });

export const useUpdateAccount = (accountId: string) =>
  useMutation({ mutationFn: (patch: AccountPatch) => api.updateAccount(accountId, patch) });

/** The add-account panel's 5 s poll: silent, it just keeps waiting. */
export const useAccountStatus = () =>
  useMutation({ mutationFn: (accountId: string) => api.accountStatus(accountId), meta: { silent: true } });

export const useCheckAccount = () =>
  useMutation({ mutationFn: (accountId: string) => api.checkAccount(accountId) });

export const useDeleteAccount = (accountId: string) =>
  useMutation({ mutationFn: () => api.deleteAccount(accountId) });

export const useSwitchAccount = (taskId: string) =>
  useMutation({
    mutationFn: ({ to, when }: { to: string; when?: AccountSwitchWhen }) =>
      api.switchAccount(taskId, to, when),
  });

export const useCancelAccountSwitch = (taskId: string) =>
  useMutation({ mutationFn: () => api.cancelAccountSwitch(taskId) });

/** The Start menu's Account pick of a draft. */
export const usePinDraft = (taskId: string) =>
  useMutation({ mutationFn: (accountId: string | null) => api.pinDraft(taskId, accountId) });

/** Stop a running Main job; a 404 means it already ended (a quiet note, not an error). The ended row comes over SSE. */
export const useStopMainJob = (taskId: string) =>
  useMutation({
    mutationFn: (jobId: string) => api.stopMainJob(taskId, jobId),
    meta: { silent: true },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) toast("The Main job already ended");
      else if (!isUnauthorized(error)) toast.error(errorMessage(error));
    },
  });

/** The chip sits inside card links: a tap (also inside its portaled picker) never opens the link. */
export const stopLink = (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
};
