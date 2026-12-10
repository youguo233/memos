package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/store"
)

func createPasswordUserWithRole(ctx context.Context, t *testing.T, ts *TestService, username, password string, role store.Role) *store.User {
	t.Helper()
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
	require.NoError(t, err)
	user, err := ts.Store.CreateUser(ctx, &store.User{
		Username:     username,
		Role:         role,
		Email:        testEmailForUsername(username),
		PasswordHash: string(passwordHash),
	})
	require.NoError(t, err)
	return user
}

func personalTestPasswordSignIn(ctx context.Context, ts *TestService, username, password string) error {
	_, err := ts.Service.SignIn(api.WithHeaderCarrier(ctx), &apipb.SignInRequest{
		Credentials: &apipb.SignInRequest_PasswordCredentials_{
			PasswordCredentials: &apipb.SignInRequest_PasswordCredentials{Username: username, Password: password},
		},
	})
	return err
}

func setPersonalDisallowPasswordAuth(ctx context.Context, ts *TestService, user *store.User, value bool) error {
	_, err := ts.Service.UpdateUserSetting(ts.CreateUserContext(ctx, user.ID), &apipb.UpdateUserSettingRequest{
		UserSetting: &apipb.UserSetting{
			Name: "users/" + user.Username + "/settings/GENERAL",
			Value: &apipb.UserSetting_GeneralSetting_{
				GeneralSetting: &apipb.UserSetting_GeneralSetting{DisallowPasswordAuth: value},
			},
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"disallow_password_auth"}},
	})
	return err
}

func addTestPasskey(ctx context.Context, t *testing.T, ts *TestService, userID int32, credentialID string) *store.UserPasskey {
	t.Helper()
	p, err := ts.Store.CreateUserPasskey(ctx, &store.UserPasskey{UserID: userID, CredentialID: credentialID, Name: "key", Credential: "{}"})
	require.NoError(t, err)
	return p
}

func hasErrorInfoReason(err error, reason string) bool {
	for _, detail := range status.Convert(err).Details() {
		if info, ok := detail.(*errdetails.ErrorInfo); ok && info.GetReason() == reason {
			return true
		}
	}
	return false
}

func TestPersonalDisallowPasswordAuthRequiresAlternativeLogin(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user := createPasswordUserWithRole(ctx, t, ts, "noalt", "secret-password", store.RoleUser)

	err := setPersonalDisallowPasswordAuth(ctx, ts, user, true)
	require.Error(t, err)
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	require.NoError(t, personalTestPasswordSignIn(ctx, ts, user.Username, "secret-password"))

	addTestPasskey(ctx, t, ts, user.ID, "cred-noalt")
	require.NoError(t, setPersonalDisallowPasswordAuth(ctx, ts, user, true))

	got, err := ts.Service.GetUserSetting(ts.CreateUserContext(ctx, user.ID), &apipb.GetUserSettingRequest{
		Name: "users/" + user.Username + "/settings/GENERAL",
	})
	require.NoError(t, err)
	require.True(t, got.GetGeneralSetting().GetDisallowPasswordAuth())

	// Updating another general field keeps the personal flag.
	_, err = ts.Service.UpdateUserSetting(ts.CreateUserContext(ctx, user.ID), &apipb.UpdateUserSettingRequest{
		UserSetting: &apipb.UserSetting{
			Name: "users/" + user.Username + "/settings/GENERAL",
			Value: &apipb.UserSetting_GeneralSetting_{
				GeneralSetting: &apipb.UserSetting_GeneralSetting{Locale: "zh-Hans"},
			},
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"locale"}},
	})
	require.NoError(t, err)
	got, err = ts.Service.GetUserSetting(ts.CreateUserContext(ctx, user.ID), &apipb.GetUserSettingRequest{
		Name: "users/" + user.Username + "/settings/GENERAL",
	})
	require.NoError(t, err)
	require.True(t, got.GetGeneralSetting().GetDisallowPasswordAuth())
	require.Equal(t, "zh-Hans", got.GetGeneralSetting().GetLocale())

	// Turning it off is always allowed.
	require.NoError(t, setPersonalDisallowPasswordAuth(ctx, ts, user, false))
	require.NoError(t, personalTestPasswordSignIn(ctx, ts, user.Username, "secret-password"))
}

func TestPersonalDisallowPasswordAuthBlocksOnlyThatAccount(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	admin := createPasswordUserWithRole(ctx, t, ts, "personal-admin", "admin-password", store.RoleAdmin)
	other := createPasswordUserWithRole(ctx, t, ts, "personal-other", "other-password", store.RoleUser)

	_, err := ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{UserID: admin.ID, Provider: "google", ExternUID: "admin-sub"})
	require.NoError(t, err)
	require.NoError(t, setPersonalDisallowPasswordAuth(ctx, ts, admin, true))

	err = personalTestPasswordSignIn(ctx, ts, admin.Username, "admin-password")
	require.Error(t, err)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	require.True(t, hasErrorInfoReason(err, "PERSONAL_PASSWORD_AUTH_DISABLED"))

	// The account's password-login setting is checked before the password, so a
	// wrong password still reports that password sign-in is disabled.
	err = personalTestPasswordSignIn(ctx, ts, admin.Username, "wrong-password")
	require.Error(t, err)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	require.True(t, hasErrorInfoReason(err, "PERSONAL_PASSWORD_AUTH_DISABLED"))

	// Another account is unaffected.
	require.NoError(t, personalTestPasswordSignIn(ctx, ts, other.Username, "other-password"))
}

func TestPersonalDisallowPasswordAuthBlocksRemovingLastAlternative(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user := createPasswordUserWithRole(ctx, t, ts, "lastalt", "secret-password", store.RoleUser)
	_, err := ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{UserID: user.ID, Provider: "google", ExternUID: "lastalt-sub"})
	require.NoError(t, err)
	_, err = ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{UserID: user.ID, Provider: "github", ExternUID: "lastalt-gh"})
	require.NoError(t, err)
	require.NoError(t, setPersonalDisallowPasswordAuth(ctx, ts, user, true))

	userCtx := ts.CreateUserContext(ctx, user.ID)
	_, err = ts.Service.DeleteLinkedIdentity(userCtx, &apipb.DeleteLinkedIdentityRequest{
		Name: "users/" + user.Username + "/linkedIdentities/github",
	})
	require.NoError(t, err)

	_, err = ts.Service.DeleteLinkedIdentity(userCtx, &apipb.DeleteLinkedIdentityRequest{
		Name: "users/" + user.Username + "/linkedIdentities/google",
	})
	require.Error(t, err)
	require.Equal(t, codes.FailedPrecondition, status.Code(err))

	identities, err := ts.Store.ListUserIdentities(ctx, &store.FindUserIdentity{UserID: &user.ID})
	require.NoError(t, err)
	require.Len(t, identities, 1)
}
