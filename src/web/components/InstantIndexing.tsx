import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { indexNowResult, parseIndexNowUrls } from "../../shared/indexnow";
import { compareVersions, INDEXNOW_SUBMIT_SINCE, SEO_TOOLS_SINCE } from "../../shared/plugin-version";
import { MAX_INDEXNOW_URLS, type IndexNow, type IndexNowSubmit, type SiteSummary } from "../../shared/types";
import { fetchIndexNow, fetchSeoTools, saveSeoTools, submitIndexNow, switchIndexNow } from "../api";
import { plural, timeAgo } from "../format";
import { CopyField } from "./CopyField";
import { HelpTip } from "./HelpTip";
import { EmptyRow, Section } from "./Section";
import { Spinner } from "./Spinner";

/** Submit pages to IndexNow now, and see what was sent lately. Shown while instant indexing is on. */
function SubmitPages(props: { site: SiteSummary }) {
  const { site } = props;
  const queryClient = useQueryClient();
  const queryKey = ["site", site.id, "seo", "indexnow"];
  const isStatic = site.kind === "static";
  const supported =
    isStatic || (!!site.plugin_version && compareVersions(site.plugin_version, INDEXNOW_SUBMIT_SINCE) >= 0);
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const status = useQuery({ queryKey, queryFn: () => fetchIndexNow(site.id), enabled: supported });
  const submit = useMutation({
    mutationFn: (body: IndexNowSubmit) => submitIndexNow(site.id, body),
    onSuccess: (data, body) => {
      queryClient.setQueryData<IndexNow>(queryKey, (old) => ({ ...data, live: old?.live }));
      if ("urls" in body && indexNowResult(data.log[0]?.status ?? 0).ok) setText("");
    },
    onSettled: () => setConfirming(false),
  });

  if (!supported) {
    return (
      <p className="border-t px-4 py-3 text-sm text-muted-foreground">
        Submitting pages from here needs KontrolWP Connect {INDEXNOW_SUBMIT_SINCE} or later on this site. It updates
        automatically; select Sync now to check.
      </p>
    );
  }
  if (status.isPending) {
    return (
      <div className="flex justify-center border-t py-6">
        <Spinner className="size-4 text-muted-foreground" label="Loading" />
      </div>
    );
  }
  if (status.error) return <p className="border-t px-4 py-3 text-sm text-destructive">{status.error.message}</p>;

  const data = status.data;
  if (data.blocked) return <p className="border-t px-4 py-3 text-sm text-muted-foreground">{data.blocked}</p>;
  const urls = parseIndexNowUrls(text);
  const tooMany = urls.length > MAX_INDEXNOW_URLS;
  return (
    <>
      {!isStatic && data.live && !data.live.ok && (
        <p className="border-t px-4 py-3 text-sm text-yellow-900 dark:text-yellow-200">
          Search engines cannot confirm the key yet: {data.live.detail}
        </p>
      )}
      <div className="border-t px-4 py-3">
        <p className="mb-2 flex items-center gap-1.5 text-sm font-medium">
          Submit pages now
          <HelpTip>
            One address per line, such as /about.{" "}
            {isStatic
              ? "Use it right after a deploy, or for changes your sitemap does not show."
              : "Use it for pages that changed without being saved in WordPress. Changes you publish are sent on their own."}
          </HelpTip>
        </p>
        <Textarea
          aria-label="Addresses to submit, one per line"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={"/about\n/blog/new-post"}
          rows={3}
        />
        {tooMany && (
          <p className="mt-2 text-sm text-destructive">Submit up to {MAX_INDEXNOW_URLS} addresses at a time.</p>
        )}
        {submit.error && <p className="mt-2 text-sm text-destructive">{submit.error.message}</p>}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setConfirming(true)} disabled={submit.isPending}>
            Submit all pages
          </Button>
          <Button
            size="sm"
            onClick={() => submit.mutate({ urls })}
            disabled={submit.isPending || urls.length === 0 || tooMany}
          >
            {submit.isPending && !confirming && <Spinner className="size-4" />}
            Submit
          </Button>
        </div>
      </div>
      <div className="border-t px-4 py-3 text-sm font-medium">Recent submissions</div>
      {data.log.length === 0 ? (
        <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground">Nothing sent yet.</p>
      ) : (
        <ul className="max-h-72 divide-y overflow-auto border-t">
          {data.log.map((entry, index) => {
            const result = indexNowResult(entry.status);
            return (
              <li key={`${entry.at}-${index}`} className="px-4 py-2.5 text-sm">
                <p className="wrap-anywhere">
                  {entry.url}
                  {entry.count > 1 && ` and ${plural(entry.count - 1, "other")}`}
                </p>
                <p className={`text-xs ${result.ok ? "text-muted-foreground" : "text-destructive"}`}>
                  {timeAgo(entry.at)}, {entry.auto ? "automatic" : "from KontrolWP"}. {result.text}
                  {entry.via && ` Sent through ${entry.via}, which shares it with the others.`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {confirming && (
        <Dialog open onOpenChange={(open) => !open && !submit.isPending && setConfirming(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Submit all pages?</DialogTitle>
              <DialogDescription>
                {isStatic
                  ? "Sends every page in the site's sitemap, up to 5,000."
                  : "Sends every published page that is not hidden from search, up to 5,000."}{" "}
                Do this after a change to the
                whole site, such as a redesign or a move. Sending unchanged pages often can make search engines ignore
                the site.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(false)} disabled={submit.isPending}>
                Cancel
              </Button>
              <Button onClick={() => submit.mutate({ all: true })} disabled={submit.isPending}>
                {submit.isPending && <Spinner className="size-4" />}
                Submit all pages
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** The file the owner adds to a static site, and whether it is there. */
function KeyFileSteps(props: { data: IndexNow; checking: boolean; onCheck: () => void }) {
  const { data } = props;
  const key = data.key ?? "";
  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([key], { type: "text/plain" }));
    link.download = `${key}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <div className="border-t px-4 py-3">
      <p className="text-sm font-medium">Add the key file to your site</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Search engines look for this file to confirm the site is yours. Put it in the folder your site is published
        from, so it opens at the address below, then deploy.
      </p>
      <div className="mt-3">
        <CopyField value={data.key_url} />
      </div>
      <p className="mt-3 text-sm text-yellow-900 dark:text-yellow-200">{data.live?.detail}</p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={download}>
          Download file
        </Button>
        <Button size="sm" onClick={props.onCheck} disabled={props.checking}>
          {props.checking && <Spinner className="size-4" />}
          Check again
        </Button>
      </div>
    </div>
  );
}

/** Instant indexing for a static site: the switch, the key file, then submitting once the file is there. */
function StaticIndexing(props: { site: SiteSummary }) {
  const { site } = props;
  const queryClient = useQueryClient();
  const queryKey = ["site", site.id, "seo", "indexnow"];
  const status = useQuery({ queryKey, queryFn: () => fetchIndexNow(site.id) });
  const save = useMutation({
    mutationFn: (enabled: boolean) => switchIndexNow(site.id, enabled),
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });
  if (status.isPending) {
    return (
      <div className="flex justify-center py-12">
        <Spinner className="size-5 text-muted-foreground" label="Loading" />
      </div>
    );
  }
  if (!status.data) return <p className="mt-6 text-sm text-destructive">{status.error?.message}</p>;
  const data = status.data;
  return (
    <Section
      title="Instant indexing"
      hint="Uses IndexNow to tell Bing, Yandex, Naver and other search engines about new, changed and removed pages, so they do not wait to find them. KontrolWP compares your sitemap about once an hour and whenever the site syncs; changed pages are noticed by their lastmod date. Each search engine still decides what to list. Google does not use IndexNow; it finds changes through your sitemap."
    >
      <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
        <p className="min-w-0 flex-1 text-sm font-medium">Notify search engines when the sitemap changes</p>
        {save.isPending && <Spinner className="size-4 text-muted-foreground" label="Saving" />}
        <Switch
          checked={save.isPending ? save.variables : !!data.enabled}
          onCheckedChange={(value) => save.mutate(value)}
          disabled={save.isPending}
        />
      </label>
      {save.error && <p className="border-t px-4 py-3 text-sm text-destructive">{save.error.message}</p>}
      {data.enabled &&
        !save.isPending &&
        (data.live?.ok ? (
          <SubmitPages site={site} />
        ) : (
          <KeyFileSteps data={data} checking={status.isFetching} onCheck={() => void status.refetch()} />
        ))}
    </Section>
  );
}

/** Instant indexing for either kind of site. */
export function InstantIndexingTab(props: { site: SiteSummary }) {
  return props.site.kind === "static" ? <StaticIndexing site={props.site} /> : <WordPressIndexing site={props.site} />;
}

/** The switch that tells search engines about changes as they happen, with submitting by hand below it. */
function WordPressIndexing(props: { site: SiteSummary }) {
  const { site } = props;
  const queryClient = useQueryClient();
  // The switch is saved with the verification codes and files, so both views share one read.
  const queryKey = ["site", site.id, "seo", "tools"];
  const supported = !!site.plugin_version && compareVersions(site.plugin_version, SEO_TOOLS_SINCE) >= 0;
  const tools = useQuery({ queryKey, queryFn: () => fetchSeoTools(site.id), enabled: supported });
  const save = useMutation({
    mutationFn: (indexnow: boolean) => saveSeoTools(site.id, { ...tools.data!.settings, indexnow }),
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });

  if (!supported) {
    return (
      <Section title="Instant indexing">
        <EmptyRow>
          This needs KontrolWP Connect {SEO_TOOLS_SINCE} or later on this site. It updates automatically; select Sync
          now to check.
        </EmptyRow>
      </Section>
    );
  }
  if (tools.isPending) {
    return (
      <div className="flex justify-center py-12">
        <Spinner className="size-5 text-muted-foreground" label="Loading" />
      </div>
    );
  }
  if (tools.error) return <p className="mt-6 text-sm text-destructive">{tools.error.message}</p>;

  const { settings, conflict } = tools.data;
  return (
    <Section
      title="Instant indexing"
      hint="Uses IndexNow to tell Bing, Yandex, Naver and other search engines the moment a page is published, changed or removed, so they do not wait to find it. Each one still decides what to list. Google does not use IndexNow; it finds changes through your sitemap. KontrolWP makes the key and answers for its file."
    >
      {conflict && (
        <p className="border-b px-4 py-3 text-sm text-yellow-900 dark:text-yellow-200">
          {conflict} is active on this site, so KontrolWP does not submit pages. Deactivate {conflict} to use this.
        </p>
      )}
      <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
        <p className="min-w-0 flex-1 text-sm font-medium">Notify search engines when content changes</p>
        {save.isPending && <Spinner className="size-4 text-muted-foreground" label="Saving" />}
        <Switch
          checked={save.isPending ? save.variables : settings.indexnow}
          onCheckedChange={(value) => save.mutate(value)}
          disabled={save.isPending}
        />
      </label>
      {save.error && <p className="border-t px-4 py-3 text-sm text-destructive">{save.error.message}</p>}
      {settings.indexnow && !conflict && !save.isPending && <SubmitPages site={site} />}
    </Section>
  );
}
