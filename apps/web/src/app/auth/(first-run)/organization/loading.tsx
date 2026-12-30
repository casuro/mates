import { AuthFrame } from "@/components/auth/auth-frame";
import { Skeleton } from "@/components/ui/skeleton";

// While the organization gate renders on the server: the first step's shape.
export default function OrganizationLoading() {
  return (
    <AuthFrame title="Name your organization">
      <div aria-busy="true" className="w-full space-y-2 pb-10">
        <Skeleton className="h-9 w-full rounded-lg bg-casuro-dark/6" />
        <Skeleton className="h-9 w-full rounded-lg bg-casuro-dark/6" />
      </div>
    </AuthFrame>
  );
}
