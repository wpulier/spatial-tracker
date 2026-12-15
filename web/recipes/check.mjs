import { library, tests } from "./library.mjs";
export default library.flatMap((item) => tests(item));
