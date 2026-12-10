package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func TestAuthenticationConfigurationMutation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestingStore(ctx, t)
	t.Cleanup(func() { require.NoError(t, ts.Close()) })

	general := &storepb.InstanceSetting{
		Key: storepb.InstanceSettingKey_GENERAL,
		Value: &storepb.InstanceSetting_GeneralSetting{GeneralSetting: &storepb.InstanceGeneralSetting{
			DisallowPasswordAuth: true,
		}},
	}
	// Password sign-in may be disabled without an identity provider: passkeys remain an alternative.
	_, err := ts.UpsertInstanceGeneralSettingSafely(ctx, general)
	require.NoError(t, err)

	provider, err := ts.CreateIdentityProvider(ctx, createTestOAuth2IDP("Primary", "primary-sso"))
	require.NoError(t, err)
	_, err = ts.UpsertInstanceGeneralSettingSafely(ctx, general)
	require.NoError(t, err)

	err = ts.DeleteIdentityProviderSafely(ctx, &store.DeleteIdentityProvider{ID: provider.Id})
	require.NoError(t, err)

	stored, err := ts.GetInstanceGeneralSetting(ctx)
	require.NoError(t, err)
	require.True(t, stored.GetDisallowPasswordAuth())
}
