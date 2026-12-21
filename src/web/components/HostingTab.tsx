import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ArchiveIcon, EraserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { CloudwaysApp, SiteSummary } from "../../shared/types";
import {
  fetchCloudwaysApps,
  setSiteHosting,
  startHostingAction,
} from "../api";
import { ConfirmDialog, TaskRow, useCloudwaysTask, useSiteApp } from "./CloudwaysTask";
import { EmptyRow, Section } from "./Section";

const APP_TYPES: Record<string, string> = {
  wordpress: "WordPress",
  wordpressmu: "WordPress Multisite",
  woocommerce: "WooCommerce",
  phpstack: "PHP",
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The Cloudways application a site runs on, with what can be done there. */
export function HostingTab(props: { site: SiteSummary }) {
  const { site } = props;
  const { hosting, app, features } = useSiteApp(site.id);

  return (
    <>
      <Section title="Cloudways">
        {hosting.isPending ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : app ? (
          <AppDetails app={app} />
        ) : hosting.error ? (
          <p className="px-4 py-6 text-sm text-destructive">{hosting.error.message}</p>
        ) : (
          <EmptyRow>Cloudways has no application for this site.</EmptyRow>
        )}
      </Section>
      {app && (features?.cache || features?.backups) && (
        <Section title="Actions">
          <div className="divide-y">
            {features.cache && (
              <HostingAction
                siteId={site.id}
                action="cache"
                title="Application cache"
                button="Clear cache"
                icon={<EraserIcon />}
                running="Clearing the cache..."
                done="Cache cleared."
              />
            )}
            {features.backups && (
              <HostingAction
                siteId={site.id}
                action="backup"
                title="Files and database"
                button="Back up now"
                icon={<ArchiveIcon />}
                running="Cloudways is backing up this site. This can take several minutes and carries on if you leave."
                done="Backup finished."
              />
            )}
          </div>
        </Section>
      )}
      {app && features?.restore && <RestoreSection site={site} canUndo={!!hosting.data?.can_undo_restore} />}
    </>
  );
}

function AppDetails(props: { app: CloudwaysApp }) {
  const { app } = props;
  const { server } = app;
  const rows = [
    ["Application", app.name],
    ["Type", [APP_TYPES[app.type] ?? capitalize(app.type), app.version].filter(Boolean).join(" ")],
    ["Server", server.name],
    ["IP address", server.ip],
  ].filter(([, value]) => value);
  return (
    <dl className="divide-y text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-right wrap-break-word">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A button that starts something on Cloudways, then follows it until it ends. */
function HostingAction(props: {
  siteId: number;
  action: "cache" | "backup";
  title: string;
  button: string;
  icon: ReactNode;
  running: string;
  done: string;
}) {
  const task = useCloudwaysTask(() => startHostingAction(props.siteId, props.action));
  return (
    <TaskRow title={props.title} task={task} running={props.running} done={props.done}>
      <Button size="sm" variant="outline" loading={task.busy} onClick={() => task.start()}>
        {!task.busy && props.icon}
        {props.button}
      </Button>
    </TaskRow>
  );
}

/** Restore the site from one of Cloudways' backups, or undo the last restore. Both ask first. */
function RestoreSection(props: { site: SiteSummary; canUndo: boolean }) {
  const { site } = props;
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: ["hosting", site.id] });
  const [time, setTime] = useState("");
  const [confirming, setConfirming] = useState<"restore" | "undo" | null>(null);
  const list = useCloudwaysTask(() => startHostingAction(site.id, "restore-points"));
  const restore = useCloudwaysTask((from: string) => startHostingAction(site.id, "restore", { time: from }), reload);
  const undo = useCloudwaysTask(() => startHostingAction(site.id, "restore/undo"), reload);
  const points = list.state === "done" ? list.operation?.restore_points : undefined;
  const busy = restore.busy || undo.busy;
  // Only while there is a restore to undo, or to say how undoing it went.
  const showUndo = !restore.busy && restore.state !== "failed" && (props.canUndo || undo.busy || !!undo.state);
  const confirm = () => {
    if (confirming === "restore") {
      undo.reset();
      restore.start(time);
    } else {
      restore.reset();
      undo.start();
    }
    setConfirming(null);
  };

  return (
    <Section title="Restore">
      <div className="divide-y">
        <TaskRow
          title="Restore from a backup"
          task={restore.state || restore.busy || restore.error ? restore : list}
          running={restore.busy ? "Cloudways is restoring this site. It carries on if you leave." : "Asking Cloudways for its backups..."}
          done={
            restore.state === "done"
              ? "Restored."
              : !points
                ? "Cloudways did not send a list of backups."
                : points.length
                  ? "Times are in UTC."
                  : "Cloudways has no backups of this site."
          }
        >
          {points?.length ? (
            <div className="flex flex-wrap gap-2">
              <Select aria-label="Backup to restore" value={time} disabled={busy} onValueChange={setTime}>
                <option value="">Choose a backup</option>
                {points.map((point) => (
                  <option key={point} value={point}>
                    {point}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="outline" loading={restore.busy} disabled={!time || busy} onClick={() => setConfirming("restore")}>
                Restore
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" loading={list.busy} onClick={() => list.start()}>
              Show backups
            </Button>
          )}
        </TaskRow>
        {showUndo && (
          <TaskRow title="Undo the last restore" task={undo} running="Undoing the last restore..." done="The last restore was undone.">
            <Button size="sm" variant="outline" loading={undo.busy} disabled={busy || !props.canUndo} onClick={() => setConfirming("undo")}>
              Undo restore
            </Button>
          </TaskRow>
        )}
      </div>
      <ConfirmDialog
        open={!!confirming}
        title={confirming === "undo" ? `Undo the last restore of ${site.name}?` : `Restore ${site.name}?`}
        button={confirming === "undo" ? "Undo restore" : "Restore"}
        onCancel={() => setConfirming(null)}
        onConfirm={confirm}
      >
        {confirming === "undo"
          ? "This puts back the files and database from just before the last restore. Anything added to the site since then is lost. Cloudways keeps that copy for 24 hours."
          : `This replaces the live site's files and database with the backup from ${time} UTC. Posts, comments, orders and changes made since then are lost. Cloudways keeps a copy of the site as it is now for 24 hours, so you can undo it.`}
      </ConfirmDialog>
    </Section>
  );
}

/** Choose a site's Cloudways application, or leave it to match by domain. */
export function CloudwaysAppSelect(props: { site: SiteSummary }) {
  const { site } = props;
  const queryClient = useQueryClient();
  const apps = useQuery({ queryKey: ["cloudways", "apps"], queryFn: fetchCloudwaysApps, refetchInterval: false });
  const save = useMutation({
    mutationFn: (appId: string | null) => setSiteHosting(site.id, appId),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["site", site.id] });
      queryClient.invalidateQueries({ queryKey: ["hosting", site.id] });
    },
  });
  if (apps.error) return <p className="text-xs text-destructive">{apps.error.message}</p>;
  const list = apps.data?.apps ?? [];
  const value = (save.isPending ? save.variables : site.cloudways_app_id) ?? "";
  return (
    <>
      <Select
        aria-label="Cloudways application"
        value={value}
        disabled={apps.isPending || save.isPending}
        onValueChange={(next) => save.mutate(next || null)}
      >
        <option value="">{apps.isPending ? "Loading applications..." : "Match by domain"}</option>
        {value && !list.some((app) => app.id === value) && <option value={value}>Application {value}</option>}
        {list.map((app) => (
          <option key={app.id} value={app.id}>
            {app.name} ({app.server.name})
          </option>
        ))}
      </Select>
      {save.error && <p className="mt-1 text-xs text-destructive">{save.error.message}</p>}
    </>
  );
}
