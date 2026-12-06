import "@fontsource/geist-sans/400.css";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-sans/700.css";
import "@fontsource/geist-mono/500.css";
import "./fonts/libron/libron.css";
import "@fontsource/lato/400.css";
import "@fontsource/lato/700.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { App } from "./App";
import { AdminPage } from "./pages/Admin";
import "./tokens.css";
import "./index.css";
import { AuthProvider, ClientProvider } from "@mdb/client/react";
import { api } from "./lib/api";
import { localStore } from "./lib/storage";
import { speech } from "./lib/tts";
import { Cheatsheets } from "./pages/Cheatsheets";
import { CheatsheetView } from "./pages/CheatsheetView";
import { Dashboard } from "./pages/Dashboard";
import { ExercisePlayer } from "./pages/ExercisePlayer";
import { Flashcards } from "./pages/Flashcards";
import { Exercises } from "./pages/Exercises";
import { ImportPage } from "./pages/Import";
import { Login } from "./pages/Login";
import { NoteEditor } from "./pages/NoteEditor";
import { NotesPage } from "./pages/Notes";
import { OAuthConsent } from "./pages/OAuthConsent";
import { PublicNote } from "./pages/PublicNote";
import { PublicEdit } from "./pages/PublicEdit";
import { SeriesPage } from "./pages/SeriesPage";
import { SettingsPage } from "./pages/Settings";
import { StoriesPage } from "./pages/Stories";
import { StoryEditor } from "./pages/StoryEditor";
import { StoryGenerate } from "./pages/StoryGenerate";
import { StoryReader } from "./pages/StoryReader";
import { VocabPage } from "./pages/Vocab";

const router = createBrowserRouter([
  { path: "/login", element: <Login /> },
  { path: "/oauth/authorize", element: <OAuthConsent /> },
  // A note shared by link: for anyone, no sign-in.
  { path: "/n/:token", element: <PublicNote /> },
  // A note editable by link: live, for anyone with it.
  { path: "/e/:token", element: <PublicEdit /> },
  {
    path: "/",
    element: <App />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: "cheatsheets", element: <Cheatsheets /> },
      { path: "cheatsheets/:id", element: <CheatsheetView /> },
      { path: "exercises", element: <Exercises /> },
      { path: "exercises/:id", element: <ExercisePlayer /> },
      { path: "stories", element: <StoriesPage /> },
      { path: "series/:id", element: <SeriesPage /> },
      { path: "stories/new", element: <StoryEditor /> },
      { path: "stories/generate", element: <StoryGenerate /> },
      { path: "stories/:id", element: <StoryReader /> },
      { path: "stories/:id/edit", element: <StoryEditor key="edit" /> },
      { path: "vocab", element: <VocabPage /> },
      { path: "vocab/study", element: <Flashcards /> },
      { path: "notes", element: <NotesPage /> },
      { path: "notes/:id", element: <NoteEditor /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/:tab", element: <SettingsPage /> },
      { path: "admin", element: <AdminPage /> },
      { path: "admin/:tab", element: <AdminPage /> },
      { path: "import", element: <ImportPage /> },
      // Large (every package's licence): its own chunk, loaded when opened.
      { path: "licenses", lazy: async () => ({ Component: (await import("./pages/Licenses")).Licenses }) },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ClientProvider api={api} speech={speech} storage={localStore}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </ClientProvider>
  </StrictMode>,
);
