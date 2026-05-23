import { buildBaseScoutGuidelines } from "./index.js"
import os from "os";
import path from "path";

export const getUIGuidelines = (rootPath: string): string =>
      buildBaseScoutGuidelines({
            agentRole:
                  "Before generating any UI component, you MUST follow the Guidelines Resolution Protocol below.",

            guidelinesFolder: path.join(os.homedir(), ".lite-code", "projects", path.basename(rootPath), "guidelines", "UI-guidelines.md"),

            searchTargets: `
  - Form   → *.tsx/*.jsx files containing <form, <Form, useForm, zodResolver, handleSubmit
  - Modal  → files with <Dialog, <Modal, isOpen, onClose
  - Table  → files with <Table, <DataGrid, columns, rows
  - Button → files with <Button, variant=, size=`,

            extractionFields: `
  - layout: structure pattern (e.g. vertical stack, two-column grid)
  - validation: library used (e.g. zod + react-hook-form, yup, none)
  - styling: approach (e.g. Tailwind utility classes, CSS modules, styled-components)
  - state_management: (e.g. local useState, form context, Zustand slice)
  - error_display: (e.g. inline under field, toast, summary block)
  - submission: (e.g. async handler, optimistic update, mutation hook)
  - accessibility: (e.g. aria-labels present, label htmlFor used)
  - notable_patterns: any recurring idioms worth preserving`,

            synthesisFields: `
  - Structure: standard layout pattern
  - Validation: library + schema pattern
  - Styling: classes, tokens, or utility approach
  - State & Submission: how state and async logic is handled
  - Error Handling: how and where errors are surfaced
  - Accessibility: required aria attributes, label patterns`,
      });