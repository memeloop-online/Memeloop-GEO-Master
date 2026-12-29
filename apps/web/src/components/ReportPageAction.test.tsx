import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../api/client";
import * as sources from "../api/citationInsights";
import {
  projectQueryKeys,
  useProjectQuery,
  type CitationSite,
} from "../api/projects";
import i18n from "../i18n";
import { ReportPageAction } from "./ReportPageAction";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    session: { user: { id: "user" }, operator: { id: "operator" } },
  }),
}));

const host = "local.guide.example.org";
const parent: CitationSite = { host: "guide.example.org", kind: "media" };
const project = (revision: number, citation_sites?: CitationSite[]) => ({
  id: "project",
  revision,
  settings: { citation_sites },
});

function setup(sites?: CitationSite[], writable = true, paths = ["/post"]) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(
    projectQueryKeys.detail({
      userId: "user",
      operatorId: "operator",
      tenantId: "tenant",
      projectId: "project",
    }),
    project(1, sites),
  );
  vi.spyOn(sources, "getSourceChannels").mockResolvedValue([
    {
      host,
      path_prefix: "/post",
      host_relationship: "first_party_post",
      platform_id: "example",
      publication: {
        connector_availability: "available",
        account_ready: true,
        reason: null,
      },
    },
  ]);
  const patch = vi.spyOn(api, "apiFetch").mockRejectedValue(new Error());
  const ask = vi.fn();
  function Report() {
    const { data } = useProjectQuery("tenant", "project");
    return paths.map((path) => (
      <ReportPageAction
        key={path}
        tenantId="tenant"
        projectId="project"
        project={data}
        url={`https://${host}:8443${path}`}
        onAsk={writable ? ask : undefined}
      />
    ));
  }
  render(
    <QueryClientProvider client={client}>
      <Report />
    </QueryClientProvider>,
  );
  return { ask, patch };
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("updates all pages of the exact host, separately from one-off actions", async () => {
  const { ask, patch } = setup([parent], true, ["/post/1", "/info"]);
  const sites = [parent, { host, kind: "directory" } as const];
  patch
    .mockResolvedValueOnce(project(2, sites))
    .mockResolvedValueOnce(project(3, [parent]));
  const methods = () => screen.getAllByLabelText("跟进方式");
  const types = screen.getAllByRole("combobox", { name: /网站类型/ });
  expect(await screen.findByText("发布账号已连接")).toBeVisible();
  expect(types[0]).toHaveValue("");
  expect(methods()[0]).toHaveValue("community");
  expect(methods()[1]).toHaveValue("inspect");
  await userEvent.selectOptions(methods()[0], "owned");
  await userEvent.click(screen.getAllByText("问 AI 如何改进")[0]);
  expect(ask).toHaveBeenCalledWith("owned");
  expect(patch).not.toHaveBeenCalled();

  await userEvent.selectOptions(types[0], "directory");
  await waitFor(() => expect(methods()[0]).toHaveValue("listing"));
  expect(methods()[1]).toHaveValue("listing");
  expect(types[1]).toHaveValue("directory");
  expect(screen.getByText("发布账号已连接")).toBeVisible();
  expect(patch).toHaveBeenNthCalledWith(
    1,
    "/projects/project",
    expect.objectContaining({
      method: "PATCH",
      tenantId: "tenant",
      body: { revision: 1, settings: { citation_sites: sites } },
    }),
  );
  await userEvent.selectOptions(types[1], "");
  await waitFor(() => expect(methods()[0]).toHaveValue("community"));
  expect(methods()[1]).toHaveValue("inspect");
  expect(patch.mock.calls[1][1]?.body).toEqual({
    revision: 2,
    settings: { citation_sites: [parent] },
  });
  expect(patch).toHaveBeenCalledTimes(2);
});

it("keeps the saved action on failure and retries the chosen type", async () => {
  await i18n.changeLanguage("en");
  const { patch, ask } = setup([{ host, kind: "media" }]);
  patch
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(project(2, [{ host, kind: "owned" }]));
  const picker = screen.getByRole("combobox", { name: /Site type/ });
  await userEvent.selectOptions(picker, "owned");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Site type not saved",
  );
  expect(picker).toHaveValue("media");
  expect(screen.getByLabelText("Next step")).toHaveValue("editor");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Next step")).toHaveValue("owned"),
  );
  expect(patch.mock.calls[1][1]?.body).toEqual({
    revision: 1,
    settings: { citation_sites: [{ host, kind: "owned" }] },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Ask AI how to improve" }),
  );
  expect(ask).toHaveBeenCalledWith("owned");
});

it("shows the saved type without a write control in read-only reports", () => {
  const { patch } = setup([{ host, kind: "community" }], false, ["/info"]);
  expect(screen.getByText("网站类型：社区")).toBeVisible();
  expect(screen.getByLabelText("跟进方式")).toHaveValue("community");
  expect(screen.queryByRole("combobox", { name: /网站类型/ })).toBeNull();
  expect(patch).not.toHaveBeenCalled();
});

it("does not retry a stale project revision", async () => {
  const { patch } = setup();
  patch.mockRejectedValueOnce(new api.ApiError(412, {}, "conflict"));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: /网站类型/ }),
    "media",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("刷新后重新选择");
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  expect(patch).toHaveBeenCalledTimes(1);
});
