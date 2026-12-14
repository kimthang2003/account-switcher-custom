import { useRpc } from "@getpaseo/plugin/client";
import { setAccountPaused, type Account } from "../shared/contracts";
import { Button, type ThemeProps } from "./components";

export function AccountPauseButton({theme,account,disabled,run}:ThemeProps&{
  account:Account;disabled:boolean;run(action:()=>Promise<unknown>):void;
}){
  const save=useRpc(setAccountPaused);
  return <Button theme={theme} disabled={disabled} label={`${account.paused?"Enable":"Pause"} account ${account.label}`}
    onPress={()=>run(()=>save({accountId:account.id,paused:!account.paused}))}>
    {account.paused?"Enable account":"Pause account"}
  </Button>;
}
