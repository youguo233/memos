package alipay

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
)

func TestSignAndVerifyRSA2(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)

	params := map[string]string{
		"app_id":     "2021000000000000",
		"method":     "alipay.system.oauth.token",
		"format":     "JSON",
		"charset":    "utf-8",
		"sign_type":  "RSA2",
		"timestamp":  "2026-12-10 12:00:00",
		"version":    "1.0",
		"grant_type": "authorization_code",
		"code":       "auth-code",
		"sign":       "should-be-ignored",
		"empty":      "",
	}
	signature, err := SignRSA2(params, privateKey)
	require.NoError(t, err)
	require.NotEmpty(t, signature)

	content := buildSignContent(params)
	require.NotContains(t, content, "sign=")
	require.NotContains(t, content, "empty=")
	require.True(t, strings.HasPrefix(content, "app_id="), "keys must sort by ASCII")
	require.NoError(t, VerifyRSA2(content, signature, &privateKey.PublicKey))
}

func TestParsePrivateKeyFormats(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)

	pkcs1 := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(privateKey)})
	pkcs8Bytes, err := x509.MarshalPKCS8PrivateKey(privateKey)
	require.NoError(t, err)
	pkcs8 := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8Bytes})
	bare := base64.StdEncoding.EncodeToString(pkcs8Bytes)

	for name, raw := range map[string]string{
		"pkcs1": string(pkcs1),
		"pkcs8": string(pkcs8),
		"bare":  bare,
	} {
		t.Run(name, func(t *testing.T) {
			parsed, err := parsePrivateKey(raw)
			require.NoError(t, err)
			require.Equal(t, privateKey.N, parsed.N)
		})
	}
}

func TestExtractResponseContentAndParse(t *testing.T) {
	body := `{"alipay_system_oauth_token_response":{"access_token":"tok","user_id":"2088","code":"10000","msg":"Success"},"sign":"abc+sign/value=="}`
	content, signature, err := extractResponseContent(body, "alipay_system_oauth_token_response")
	require.NoError(t, err)
	require.Equal(t, "abc+sign/value==", signature)
	var parsed oauthTokenResponse
	require.NoError(t, json.Unmarshal([]byte(content), &parsed))
	require.Equal(t, "tok", parsed.AccessToken.String())
	require.Equal(t, "2088", parsed.UserID.String())
}

func TestAuthURLUsesAppID(t *testing.T) {
	provider := &IdentityProvider{
		config:  &storepb.AlipayConfig{AppId: "2021000111111111", Scope: "auth_user"},
		authURL: defaultAuthURL,
	}
	authURL, err := provider.AuthURL("https://log.hiyyg.com/auth/callback", "csrf-state")
	require.NoError(t, err)
	parsed, err := url.Parse(authURL)
	require.NoError(t, err)
	require.Equal(t, "2021000111111111", parsed.Query().Get("app_id"))
	require.Empty(t, parsed.Query().Get("client_id"))
	require.Equal(t, "auth_user", parsed.Query().Get("scope"))
	require.Equal(t, "https://log.hiyyg.com/auth/callback", parsed.Query().Get("redirect_uri"))
	require.Equal(t, "csrf-state", parsed.Query().Get("state"))
}

func TestExchangeAndUserInfo(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	pkcs8Bytes, err := x509.MarshalPKCS8PrivateKey(privateKey)
	require.NoError(t, err)

	mux := http.NewServeMux()
	mux.HandleFunc("/gateway.do", func(w http.ResponseWriter, r *http.Request) {
		require.NoError(t, r.ParseForm())
		require.Equal(t, "RSA2", r.Form.Get("sign_type"))
		require.NotEmpty(t, r.Form.Get("sign"))
		require.Equal(t, "2021000111111111", r.Form.Get("app_id"))

		params := map[string]string{}
		for key := range r.Form {
			params[key] = r.Form.Get(key)
		}
		require.NoError(t, VerifyRSA2(buildSignContent(params), r.Form.Get("sign"), &privateKey.PublicKey))

		switch r.Form.Get("method") {
		case "alipay.system.oauth.token":
			require.Equal(t, "authorization_code", r.Form.Get("grant_type"))
			require.Equal(t, "auth-code-from-callback", r.Form.Get("code"))
			_, _ = w.Write([]byte(`{"alipay_system_oauth_token_response":{"access_token":"access-1","user_id":"2088123456789012","open_id":"open-1","code":"10000","msg":"Success"},"sign":"unused"}`))
		case "alipay.user.info.share":
			require.Equal(t, "access-1", r.Form.Get("auth_token"))
			_, _ = w.Write([]byte(`{"alipay_user_info_share_response":{"user_id":"2088123456789012","nick_name":"小明","avatar":"https://img.example/a.png","code":"10000","msg":"Success"},"sign":"unused"}`))
		default:
			t.Fatalf("unexpected method %s", r.Form.Get("method"))
		}
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)

	provider, err := NewIdentityProvider(&storepb.AlipayConfig{
		AppId:      "2021000111111111",
		PrivateKey: base64.StdEncoding.EncodeToString(pkcs8Bytes),
		Scope:      "auth_user",
	})
	require.NoError(t, err)
	provider.gatewayURL = server.URL + "/gateway.do"
	provider.httpClient = server.Client()
	provider.now = func() time.Time {
		return time.Date(2026, 12, 10, 12, 0, 0, 0, time.FixedZone("CST", 8*60*60))
	}

	userInfo, err := provider.ExchangeAndUserInfo(context.Background(), "auth-code-from-callback")
	require.NoError(t, err)
	require.Equal(t, "2088123456789012", userInfo.Identifier)
	require.Equal(t, "小明", userInfo.DisplayName)
	require.Equal(t, "https://img.example/a.png", userInfo.AvatarURL)
}

func TestPreferOpenIDWhenUserIDMissing(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	pkcs8Bytes, err := x509.MarshalPKCS8PrivateKey(privateKey)
	require.NoError(t, err)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.NoError(t, r.ParseForm())
		switch r.Form.Get("method") {
		case "alipay.system.oauth.token":
			_, _ = w.Write([]byte(`{"alipay_system_oauth_token_response":{"access_token":"access-2","open_id":"only-open","code":"10000","msg":"Success"},"sign":"x"}`))
		case "alipay.user.info.share":
			_, _ = w.Write([]byte(`{"alipay_user_info_share_response":{"open_id":"only-open","nick_name":"OpenUser","code":"10000","msg":"Success"},"sign":"x"}`))
		}
	}))
	t.Cleanup(server.Close)

	provider, err := NewIdentityProvider(&storepb.AlipayConfig{
		AppId:      "2021000111111111",
		PrivateKey: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8Bytes})),
	})
	require.NoError(t, err)
	provider.gatewayURL = server.URL
	provider.httpClient = server.Client()

	userInfo, err := provider.ExchangeAndUserInfo(context.Background(), "code")
	require.NoError(t, err)
	require.Equal(t, "only-open", userInfo.Identifier)
	require.Equal(t, "OpenUser", userInfo.DisplayName)
}

func TestFlexStringAcceptsNumberAndString(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{`{"expires_in":3600,"access_token":"tok","user_id":"2088"}`, "3600"},
		{`{"expires_in":"3600","access_token":"tok","user_id":"2088"}`, "3600"},
		{`{"expires_in":null}`, ""},
		{`{}`, ""},
	}
	for _, tc := range cases {
		var parsed oauthTokenResponse
		require.NoError(t, json.Unmarshal([]byte(tc.raw), &parsed), tc.raw)
		require.Equal(t, tc.want, parsed.ExpiresIn.String(), tc.raw)
	}

	var numericCode oauthTokenResponse
	require.NoError(t, json.Unmarshal([]byte(`{"code":10000,"expires_in":3600}`), &numericCode))
	require.Equal(t, "10000", numericCode.Code.String())
}
