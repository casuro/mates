import { desc } from "drizzle-orm";
import { getVisitor } from "@/casuro";
import { db } from "@/db";
import { notes, type Note } from "@/db/schema";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addNote } from "./actions";

// The starter's one page: who is signed in and the example table, so a fresh
// app shows end to end that the gateway, the database and a server action work.
// getVisitor() reads request headers, so this page renders per request and
// `next build` never touches the database.

async function loadNotes(): Promise<{ rows: Note[]; error: string | null }> {
  try {
    const rows = await db.select().from(notes).orderBy(desc(notes.createdAt)).limit(50);
    return { rows, error: null };
  } catch (error) {
    console.error("Could not load notes", error);
    return { rows: [], error: "The database is not ready. Run bun run db:migrate." };
  }
}

export default async function Home() {
  const visitor = await getVisitor();
  const { rows, error } = await loadNotes();

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-10">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">My app</h1>
        <p className="text-sm text-muted-foreground">
          {visitor ? `Signed in as ${visitor.name ?? visitor.email} (${visitor.role})` : "No one is signed in"}
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Notes</CardTitle>
          <CardDescription>An example table. Replace it with the app&apos;s own.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {visitor ? (
            <form action={addNote} className="flex items-end gap-2">
              <div className="flex flex-1 flex-col gap-2">
                <Label htmlFor="body">New note</Label>
                <Input id="body" name="body" placeholder="Write something" required maxLength={2000} />
              </div>
              <Button type="submit">Add</Button>
            </form>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Note</TableHead>
                <TableHead>By</TableHead>
                <TableHead>When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3} className="text-muted-foreground">
                    No notes yet
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((note) => (
                  <TableRow key={note.id}>
                    <TableCell className="whitespace-normal">{note.body}</TableCell>
                    <TableCell>{note.authorName ?? note.authorId}</TableCell>
                    <TableCell>{note.createdAt.toISOString().slice(0, 16).replace("T", " ")}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </main>
  );
}
