import { defineConfig } from "vite";
import { json } from "node:stream/consumers";
import { runExperiment, type RunRequest } from "./experiment";

export default defineConfig({
  plugins: [
    {
      name: "measurement-lab",
      configurePreviewServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url?.startsWith("/api/")) {
            res.writeHead(404).end();
            return;
          }
          if (req.url !== "/__lab/run") return next();
          if (req.method !== "POST") return res.writeHead(405).end();
          try {
            const body = (await json(req)) as RunRequest;
            if (
              !["restaurant", "product"].includes(body.kind) ||
              !["normal", "partial", "stale"].includes(body.mode) ||
              typeof body.en !== "boolean" ||
              (body.draft &&
                (typeof body.draft.owned !== "string" ||
                  typeof body.draft.listing !== "string"))
            ) {
              res.writeHead(400).end();
              return;
            }
            const result = runExperiment(body);
            res
              .writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
              })
              .end(JSON.stringify(result));
          } catch {
            res.writeHead(400).end();
          }
        });
      },
    },
  ],
});
