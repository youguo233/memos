import { Checkbox } from "@usememos/ui";
import { useCallback, useEffect, useState } from "react";
import { userServiceClient } from "@/connect";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateUserGeneralSetting } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { listPasskeys } from "@/lib/passkey";
import { showErrorToast } from "@/lib/toast";
import { useTranslate } from "@/utils/i18n";
import SettingGroup from "./SettingGroup";
import { SettingList, SettingListItem } from "./SettingList";

/**
 * Per-account "disallow password login" option. It only affects the signed-in
 * user's own account, unlike the instance-wide setting of the same name.
 */
const PersonalPasswordLoginSetting = () => {
  const t = useTranslate();
  const { currentUser, userGeneralSetting, refetchSettings } = useAuth();
  const { mutate: updateUserGeneralSetting, isPending } = useUpdateUserGeneralSetting(currentUser?.name);
  const [alternativeLogins, setAlternativeLogins] = useState<number | undefined>(undefined);

  const refreshAlternatives = useCallback(async () => {
    if (!currentUser?.name) return;
    try {
      const [passkeys, { linkedIdentities }] = await Promise.all([
        listPasskeys(),
        userServiceClient.listLinkedIdentities({ parent: currentUser.name }),
      ]);
      setAlternativeLogins(passkeys.length + linkedIdentities.length);
    } catch {
      // Unknown: keep the checkbox usable and let the server enforce the guard.
      setAlternativeLogins(undefined);
    }
  }, [currentUser?.name]);

  useEffect(() => {
    refreshAlternatives();
    // Passkeys and linked identities are managed in neighbouring sections, so
    // re-check when the user comes back to this tab.
    window.addEventListener("focus", refreshAlternatives);
    return () => window.removeEventListener("focus", refreshAlternatives);
  }, [refreshAlternatives]);

  const enabled = userGeneralSetting?.disallowPasswordAuth ?? false;
  const noAlternative = alternativeLogins === 0;
  const disabled = isPending || !userGeneralSetting || (!enabled && noAlternative);

  const handleChange = (checked: boolean) => {
    updateUserGeneralSetting(
      { generalSetting: { disallowPasswordAuth: checked }, updateMask: ["disallow_password_auth"] },
      {
        onSuccess: async () => {
          await refetchSettings();
        },
        onError: (error) => {
          handleError(error, showErrorToast);
          refreshAlternatives();
        },
      },
    );
  };

  return (
    <SettingGroup
      showSeparator
      title={t("setting.account.personal-password-login-title")}
      description={t("setting.account.personal-password-login-group-description")}
    >
      <SettingList>
        <SettingListItem
          label={t("setting.account.personal-disallow-password-login")}
          description={
            !enabled && noAlternative
              ? t("setting.account.personal-disallow-password-login-no-alternative")
              : t("setting.account.personal-disallow-password-login-description")
          }
        >
          <Checkbox disabled={disabled} checked={enabled} onCheckedChange={(checked) => handleChange(checked === true)} />
        </SettingListItem>
      </SettingList>
    </SettingGroup>
  );
};

export default PersonalPasswordLoginSetting;
