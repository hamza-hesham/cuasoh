The badge logic lives in the main component. It rests on the state `isStreaming`. On user submit (`handleSubmit`), isStreaming toggles: true before contacting the model, false after receiving reply.

Current implementation doesn't currently visualise an indicator. The plan is to conditionally render an element (spinner/text) in `StatusBar` when `isStreaming` is true.

StatusBar currently only shows platform directory; remove that comment block and instead show a “BUSY” or spinner.
