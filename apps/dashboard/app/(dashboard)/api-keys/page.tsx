import { redirect } from "next/navigation";

// The old mock page showed placeholder numbers; real data lives in the workspace.
export default function Page() {
  redirect("/workspace/api-keys");
}
