// The Claude accounts' web part: several logins on this computer (Settings group, the task's chip and picker, the
// "Moving to …" line, the New task option, the dashboard's rows and cards, the sidebar's weeks, the Main job row).
// web/src/ext/load.ts imports this file, and with it every part, before the first render (none is lazy: each is small,
// and the Settings group must be there for a link to `#g-accounts`).
import { ACCOUNTS_EXT } from "@shared/extensions/accounts/accounts";
import { MAIN_JOB_ROW } from "@shared/extensions/accounts/mainJobs";
import { registerWebExtension } from "@/ext";
import { AccountMenu } from "./AccountMenu";
import { AccountSwitchLine } from "./AccountSwitchLine";
import { AccountUsage } from "./AccountUsage";
import { draftExt, needsCount, taskParts } from "./hooks";
import {
  AboutLogin,
  AccountOption,
  JobRow,
  NeedCards,
  ResetChip,
  SettingsGroup,
  SidebarWeeks,
  UsageLine,
} from "./parts";
import { TaskAccountControls } from "./TaskAccountControls";

registerWebExtension({
  id: ACCOUNTS_EXT,
  slots: {
    "settings.section": SettingsGroup,
    "settings.usageLine": UsageLine,
    "about.login": AboutLogin,
    "dashboard.usage": AccountUsage,
    "dashboard.needs": NeedCards,
    "sidebar.usage": SidebarWeeks,
    "task.badge": TaskAccountControls,
    "task.controls": TaskAccountControls,
    "task.notice": AccountSwitchLine,
    "newTask.option": AccountOption,
    "newTask.menu": AccountMenu,
    "newTask.resetChip": ResetChip,
  },
  rows: { [MAIN_JOB_ROW]: JobRow },
  needsCount,
  taskParts,
  draftExt,
});
