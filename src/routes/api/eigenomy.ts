import { createFileRoute } from "@tanstack/react-router";
import { quote, post } from "@/lib/eigenomy.server";

export const Route = createFileRoute("/api/eigenomy")({
  server: {
    handlers: {
      GET: () => quote(),
      POST: ({ request }) => post(request),
    },
  },
});
