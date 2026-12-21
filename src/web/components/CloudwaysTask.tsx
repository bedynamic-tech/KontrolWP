import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchCloudwaysOperation, fetchCloudwaysSettings, fetchHosting } from "../api";
import { useIntegrations } from "../integrations";

/** A site's Cloudways application and the features switched on, both empty while Cloudways is off. */
export function useSiteApp(siteId: number) {
  const on = !!useIntegrations().cloudways;
  const hosting = useQuery({
    queryKey: ["hosting", siteId],
    queryFn: () => fetchHosting(siteId),
    enabled: on,
    refetchInterval: false,
    staleTime: 300_000,
  });
  const settings = useQuery({
    queryKey: ["settings", "cloudways"],
    queryFn: fetchCloudwaysSettings,
    refetchInterval: false,
  });
  return {
    hosting,
    app: on ? hosting.data?.app : undefined,
    features: on ? settings.data?.features : undefined,
  };
}

/** Start something on Cloudways and follow its operation until it ends. */
export function useCloudwaysTask<T = void>(
  run: (input: T) => Promise<{ operation_id: string | null }>,
  onDone?: () => void,
) {
  const start = useMutation({ mutationFn: run });
  const operationId = start.data?.operation_id;
  const operation = useQuery({
    queryKey: ["cloudways", "operation", operationId],
    queryFn: () => fetchCloudwaysOperation(operationId!),
    enabled: !!operationId,
    // Cloudways allows 100 requests a minute for the whole account.
    refetchInterval: (query) =>
      query.state.error || (query.state.data && query.state.data.state !== "running") ? false : 5_000,
  });
  // Without an operation to follow, an accepted request is all there is to know.
  const state = !start.isSuccess ? null : !operationId ? "done" : (operation.data?.state ?? "running");

  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (state === "done") done.current?.();
  }, [state, operationId]);

  return {
    start: start.mutate,
    reset: start.reset,
    state,
    operation: operation.data,
    busy: start.isPending || (state === "running" && !operation.error),
    error:
      start.error?.message ??
      (state === "running" && operation.error
        ? `Cloudways accepted the request, but its progress could not be read. ${operation.error.message}`
        : state === "failed"
          ? operation.data?.message || "Cloudways could not finish this."
          : null),
  };
}

type Task = Pick<ReturnType<typeof useCloudwaysTask>, "busy" | "error" | "state">;

/** How a task is going, in a line; nothing before it starts. */
export function TaskStatus(props: { task: Task; running: string; done: string }) {
  const { task } = props;
  if (task.error) return <p className="mt-1 text-xs text-destructive">{task.error}</p>;
  const message = task.busy ? props.running : task.state === "done" ? props.done : null;
  return message ? <p className="mt-1 text-xs text-muted-foreground">{message}</p> : null;
}

/** A task's name and progress, with its controls beside it. */
export function TaskRow(props: { title: string; task: Task; running: string; done: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1" aria-live="polite">
        <p className="text-sm font-medium">{props.title}</p>
        <TaskStatus task={props.task} running={props.running} done={props.done} />
      </div>
      <div className="shrink-0">{props.children}</div>
    </div>
  );
}

/** Asks before a change to the live site. */
export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  button: string;
  onCancel: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.children}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={props.onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={props.onConfirm}>
            {props.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
