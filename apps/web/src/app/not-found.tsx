import Image from "next/image";
import Link from "next/link";
import { AuthFrame, GO } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <AuthFrame title="Page not found">
      <Button asChild variant="casuroDark" className={GO}>
        <Link href="/">Go home</Link>
      </Button>
    </AuthFrame>
  );
}
