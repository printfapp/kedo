import { useNavigate } from "@tanstack/react-router";
import { confirmBox } from "@/lib/ask";
import { useDeleteProject, useProjects } from "@/lib/kedo";

/**
 * Deletes a project once asked (the top bar's project menu, the sidebar's);
 * when it was the open one, another opens (or the home page, none left).
 */
export function useDeleteProjectAsked(activeId: string | undefined, view: string | undefined) {
  const remove = useDeleteProject();
  const { data: projects } = useProjects();
  const navigate = useNavigate();
  return async (id: string, name: string) => {
    const ok = await confirmBox(
      `Delete the project “${name}” with all its tasks, links and logged time? This can't be undone.`,
      { ok: "Delete", danger: true },
    );
    if (!ok) return;
    await remove.mutateAsync(id);
    if (id !== activeId) return;
    const next = projects?.find((x) => x.id !== id);
    await navigate(
      next ? { to: "/p/$projectId/$view", params: { projectId: next.id, view: view ?? "gantt" } } : { to: "/" },
    );
  };
}
