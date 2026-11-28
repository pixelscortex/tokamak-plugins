import { useClient, useQuery, view } from "@tokamak/sdk/client";
import { api } from "../server/_generated/api";

export const Home = view({ route: "/", title: "code-sync" }, () => {
  const greeting = useQuery(useClient(), api.hello.read, () => ({}));
  return (
    <section aria-label="code-sync" class="flex flex-col gap-2 p-8">
      <p role="status" class="text-row text-ink-2">
        {greeting.data()}
      </p>
    </section>
  );
});
