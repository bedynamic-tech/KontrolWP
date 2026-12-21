import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ArchiveIcon, EraserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { CloudwaysApp, SiteSummary } from "../../shared/types";
import {
  fetchCloudwaysApps,
  fetchCloudwaysOperation,
  fetchCloudwaysSettings,
  fetchHosting,
  setSiteHosting,
  startHostingAction,
} from "../api";
import { EmptyRow, Section } from "./Section";

const PROVIDERS: Record<string, string> = {
  do: "DigitalOcean",
  vultr: "Vultr",
  linode: "Linode",
  amazon: "Amazon Web Services",
  aws: "Amazon Web Services",
  gce: "Google Cloud",
};

const APP_TYPES: Record<string, string> = {
  wordpress: "WordPress",
  wordpressmu: "WordPress Multisite",
  woocommerce: "WooCommerce",
  phpstack: "PHP",
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The Cloudways application and server a site runs on, with what can be done there. */
export function HostingTab(props: { site: SiteSummary }) {
  const { site } = props;
  const hosting = useQuery({
    queryKey: ["hosting", site.id],
    queryFn: () => fetchHosting(site.id),
    refetchInterval: false,
    staleTime: 300_000,
  });
  const settings = useQuery({
    queryKey: ["settings", "cloudways"],
    queryFn: fetchCloudwaysSettings,
    refetchInterval: false,
  });
  const features = settings.data?.features;
  const app = hosting.data?.app;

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
                done="Backup finished. Restore it from the application in Cloudways."
              />
            )}
          </div>
        </Section>
      )}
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
    ["Server status", capitalize(server.status)],
    ["Provider", PROVIDERS[server.provider] ?? server.provider],
    ["Region", server.region],
    ["Size", server.size],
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
  const start = useMutation({ mutationFn: () => startHostingAction(props.siteId, props.action) });
  const operationId = start.data?.operation_id;
  const operation = useQuery({
    queryKey: ["cloudways", "operation", operationId],
    queryFn: () => fetchCloudwaysOperation(operationId!),
    enabled: !!operationId,
    // Cloudways allows 100 requests a minute for the whole account.
    refetchInterval: (query) => (query.state.error || (query.state.data && query.state.data.state !== "running") ? false : 5_000),
  });
  // Without an operation to follow, an accepted request is all there is to know.
  const state = !start.isSuccess ? null : !operationId ? "done" : (operation.data?.state ?? "running");
  const busy = start.isPending || (state === "running" && !operation.error);
  const error =
    start.error?.message ??
    (state === "running" && operation.error
      ? `Cloudways accepted the request, but its progress could not be read. ${operation.error.message}`
      : state === "failed"
        ? operation.data?.message || "Cloudways could not finish this."
        : null);

  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1" aria-live="polite">
        <p className="text-sm font-medium">{props.title}</p>
        {error ? (
          <p className="mt-1 text-xs text-destructive">{error}</p>
        ) : busy ? (
          <p className="mt-1 text-xs text-muted-foreground">{props.running}</p>
        ) : state === "done" ? (
          <p className="mt-1 text-xs text-muted-foreground">{props.done}</p>
        ) : null}
      </div>
      <Button size="sm" variant="outline" className="shrink-0" loading={busy} onClick={() => start.mutate()}>
        {!busy && props.icon}
        {props.button}
      </Button>
    </div>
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
