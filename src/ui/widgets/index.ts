/** All widgets plus promise-based shortcuts (`await input({...})`, `await confirm("…")`, …). */
import { ask } from "../page.ts";
import { confirmWidget, pauseWidget, selectWidget, type Opt } from "./choice.ts";
import { fieldsWidget, type FieldsOpts } from "./fields.ts";
import { inputWidget, type InputOpts } from "./input.ts";
import { listWidget, type ListOpts } from "./list.ts";

export { checkboxWidget, type CItem } from "./checkbox.ts";
export { confirmWidget, pauseWidget, selectWidget, type Opt } from "./choice.ts";
export { fieldsWidget, type Field, type FieldsOpts, type Get } from "./fields.ts";
export { formWidget, type FormField } from "./form.ts";
export { inputWidget, type InputOpts } from "./input.ts";
export { listWidget, type ListOpts } from "./list.ts";
export { secretWidget } from "./secret.ts";

export const input = (o: InputOpts) => ask(inputWidget(o));
export const confirm = (message: string, def = true) => ask(confirmWidget(message, def));
export const select = <T>(message: string, opts: Opt<T>[], initial = 0) => ask(selectWidget(message, opts, initial));
export const pressEnter = (message: string) => ask(pauseWidget(message));
export const fill = (o: FieldsOpts) => ask(fieldsWidget(o));
export const editList = (o: ListOpts) => ask(listWidget(o));
