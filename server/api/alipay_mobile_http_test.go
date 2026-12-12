package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestWrapAlipayMobileLaunchURL(t *testing.T) {
	authorize := "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?app_id=1&state=abc"
	launch := wrapAlipayMobileLaunchURL(authorize)
	require.True(t, stringsHasPrefix(launch, "https://ds.alipay.com/?scheme="))
	require.Contains(t, launch, "alipays")
	require.Contains(t, launch, "20000067")
}

func stringsHasPrefix(s, prefix string) bool {
	return len(s) >= len(prefix) && s[:len(prefix)] == prefix
}

func TestAlipayMobileAttemptStoreAuthorizeConfirmClaimOnceExpiryWrongSecret(t *testing.T) {
	resetAlipayMobileAttemptsForTest()
	t.Cleanup(resetAlipayMobileAttemptsForTest)

	secret := "claim-secret-value-for-test-001"
	now := time.Now()
	attempt := &alipayMobileAttempt{
		ID:               "attempt-1",
		ClaimSecretHash:  hashAlipayClaimSecret(secret),
		ConfirmationCode: "AB12CD",
		IdentityProviderName: "identity-providers/alipay",
		FlowMode:         alipayMobileFlowSignIn,
		Status:           alipayMobileStatusPending,
		CreatedAt:        now,
		ExpiresAt:        now.Add(alipayMobileAttemptTTL),
	}
	putAlipayMobileAttempt(attempt)

	got, ok := getAlipayMobileAttempt("attempt-1")
	require.True(t, ok)
	require.Equal(t, alipayMobileStatusPending, got.Status)
	require.Equal(t, "AB12CD", got.ConfirmationCode)
	require.NotEqual(t, secret, got.ClaimSecretHash)
	sum := sha256.Sum256([]byte(secret))
	require.Equal(t, hex.EncodeToString(sum[:]), got.ClaimSecretHash)

	// Authorize path stores the resolved user and moves to authorized.
	updated, err := updateAlipayMobileAttempt("attempt-1", func(a *alipayMobileAttempt) error {
		require.Equal(t, alipayMobileStatusPending, a.Status)
		a.UserID = 42
		a.ProviderUID = "alipay"
		a.ExternUID = "2088"
		a.Status = alipayMobileStatusAuthorized
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, alipayMobileStatusAuthorized, updated.Status)
	require.Equal(t, int32(42), updated.UserID)

	// Confirm.
	updated, err = updateAlipayMobileAttempt("attempt-1", func(a *alipayMobileAttempt) error {
		if a.Status != alipayMobileStatusAuthorized {
			return errAlipayMobileBadState
		}
		a.Status = alipayMobileStatusConfirmed
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, alipayMobileStatusConfirmed, updated.Status)

	// Wrong secret is rejected by claimSecretMatches.
	require.False(t, claimSecretMatches(updated, "wrong-secret"))
	require.True(t, claimSecretMatches(updated, secret))

	// Claim once.
	updated, err = updateAlipayMobileAttempt("attempt-1", func(a *alipayMobileAttempt) error {
		if !claimSecretMatches(a, secret) {
			return errAlipayMobileInvalidSecret
		}
		if a.Status != alipayMobileStatusConfirmed {
			return errAlipayMobileBadState
		}
		a.Status = alipayMobileStatusClaimed
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, alipayMobileStatusClaimed, updated.Status)

	// Second claim fails.
	_, err = updateAlipayMobileAttempt("attempt-1", func(a *alipayMobileAttempt) error {
		if a.Status != alipayMobileStatusConfirmed {
			return errAlipayMobileBadState
		}
		a.Status = alipayMobileStatusClaimed
		return nil
	})
	require.ErrorIs(t, err, errAlipayMobileBadState)

	// Expiry removes the attempt.
	resetAlipayMobileAttemptsForTest()
	expired := &alipayMobileAttempt{
		ID:              "expired-1",
		ClaimSecretHash: hashAlipayClaimSecret(secret),
		Status:          alipayMobileStatusPending,
		CreatedAt:       now.Add(-20 * time.Minute),
		ExpiresAt:       now.Add(-10 * time.Minute),
	}
	putAlipayMobileAttempt(expired)
	_, ok = getAlipayMobileAttempt("expired-1")
	require.False(t, ok)
}

func TestAlipayMobileConfirmAndClaimHTTPHandlers(t *testing.T) {
	resetAlipayMobileAttemptsForTest()
	t.Cleanup(resetAlipayMobileAttemptsForTest)

	secret := "http-claim-secret-aaaaaaaaaaaa"
	now := time.Now()
	putAlipayMobileAttempt(&alipayMobileAttempt{
		ID:               "http-attempt",
		ClaimSecretHash:  hashAlipayClaimSecret(secret),
		ConfirmationCode: "ZZ99YY",
		FlowMode:         alipayMobileFlowSignIn,
		Status:           alipayMobileStatusAuthorized,
		UserID:           1,
		CreatedAt:        now,
		ExpiresAt:        now.Add(alipayMobileAttemptTTL),
	})

	svc := &APIService{}
	mux := http.NewServeMux()
	svc.RegisterAlipayMobileRoutes(mux)

	// Confirm without auth cookie.
	confirmReq := httptest.NewRequest(http.MethodPost, "/api/v1/alipay-mobile/attempts/http-attempt/confirm", nil)
	confirmRec := httptest.NewRecorder()
	mux.ServeHTTP(confirmRec, confirmReq)
	require.Equal(t, http.StatusOK, confirmRec.Code)
	var confirmBody map[string]any
	require.NoError(t, json.Unmarshal(confirmRec.Body.Bytes(), &confirmBody))
	require.Equal(t, alipayMobileStatusConfirmed, confirmBody["status"])

	// Wrong secret on claim.
	wrongBody, _ := json.Marshal(map[string]string{"claimSecret": "nope"})
	wrongReq := httptest.NewRequest(http.MethodPost, "/api/v1/alipay-mobile/attempts/http-attempt/claim", bytes.NewReader(wrongBody))
	wrongRec := httptest.NewRecorder()
	mux.ServeHTTP(wrongRec, wrongReq)
	require.Equal(t, http.StatusUnauthorized, wrongRec.Code)

	// Claim still confirmed (not consumed by wrong secret).
	got, ok := getAlipayMobileAttempt("http-attempt")
	require.True(t, ok)
	require.Equal(t, alipayMobileStatusConfirmed, got.Status)

	// GET status.
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/alipay-mobile/attempts/http-attempt", nil)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	require.Equal(t, http.StatusOK, getRec.Code)
	var getBody map[string]any
	require.NoError(t, json.Unmarshal(getRec.Body.Bytes(), &getBody))
	require.Equal(t, "ZZ99YY", getBody["confirmationCode"])
	require.Equal(t, alipayMobileStatusConfirmed, getBody["status"])
}
