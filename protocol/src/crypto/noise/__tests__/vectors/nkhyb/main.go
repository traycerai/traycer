// Independent reproduction of the recorded Noise_NKhyb handshake vector
// (vector.json), with Go's standard library only. It reads the recorded secrets
// and both messages, opens every field as the party that can, and writes the
// final handshake hash, both split keys and both messages' digests to
// expected.json, which noise-hybrid-vector.test.ts reads. Run it from this
// directory; Go does not run in CI. The file is replaced only when the run
// succeeds, so a rejected vector.json leaves the recorded values in place:
//
//	go run . > expected.json.tmp && mv expected.json.tmp expected.json
package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hmac"
	"crypto/mlkem"
	"crypto/sha256"
	"crypto/sha3"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
)

const (
	protocolName = "Noise_NKhyb_25519+XWing+MLKEM768_AESGCM_SHA256"
	xwingLabel   = `\.//^\`
)

type vector struct {
	Prologue string `json:"prologue"`
	Secrets  struct {
		StaticPrivate      string `json:"staticPrivate"`
		PqSeed             string `json:"pqSeed"`
		InitiatorEphemeral string `json:"initiatorEphemeral"`
		ResponderEphemeral string `json:"responderEphemeral"`
		KemEphemeralSeed   string `json:"kemEphemeralSeed"`
	} `json:"secrets"`
	Message0 string `json:"message0"`
	Message1 string `json:"message1"`
}

type state struct {
	ck, h, k []byte
	n        uint64
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func unhex(text string) []byte { return must(hex.DecodeString(text)) }

func sum(parts ...[]byte) []byte {
	digest := sha256.Sum256(bytes.Join(parts, nil))
	return digest[:]
}

func mac(key []byte, parts ...[]byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(bytes.Join(parts, nil))
	return m.Sum(nil)
}

func hkdf2(ck, ikm []byte) ([]byte, []byte) {
	temp := mac(ck, ikm)
	first := mac(temp, []byte{1})
	return first, mac(temp, first, []byte{2})
}

func (s *state) mixHash(data []byte) { s.h = sum(s.h, data) }

func (s *state) mixKey(ikm []byte) {
	s.ck, s.k = hkdf2(s.ck, ikm)
	s.n = 0
}

func (s *state) open(ciphertext []byte) []byte {
	gcm := must(cipher.NewGCM(must(aes.NewCipher(s.k))))
	nonce := make([]byte, 12)
	binary.BigEndian.PutUint64(nonce[4:], s.n)
	plaintext := must(gcm.Open(nil, nonce, ciphertext, s.h))
	s.n++
	s.mixHash(ciphertext)
	return plaintext
}

func x25519(private, public []byte) []byte {
	key := must(ecdh.X25519().NewPrivateKey(private))
	return must(key.ECDH(must(ecdh.X25519().NewPublicKey(public))))
}

func x25519Public(private []byte) []byte {
	return must(ecdh.X25519().NewPrivateKey(private)).PublicKey().Bytes()
}

// X-Wing: SHAKE256(seed, 96) is the ML-KEM-768 seed (d, z) then the X25519 key.
func xwingKeys(seed []byte) (*mlkem.DecapsulationKey768, []byte, []byte) {
	expanded := sha3.SumSHAKE256(seed, 96)
	kem := must(mlkem.NewDecapsulationKey768(expanded[:64]))
	scalar := expanded[64:]
	public := append(kem.EncapsulationKey().Bytes(), x25519Public(scalar)...)
	return kem, scalar, public
}

func xwingDecapsulate(seed, ciphertext []byte) []byte {
	kem, scalar, public := xwingKeys(seed)
	ctM, ctX := ciphertext[:1088], ciphertext[1088:]
	ssM := must(kem.Decapsulate(ctM))
	ssX := x25519(scalar, ctX)
	digest := sha3.Sum256(bytes.Join(
		[][]byte{ssM, ssX, ctX, public[1184:], []byte(xwingLabel)}, nil))
	return digest[:]
}

func main() {
	var v vector
	if err := json.Unmarshal(must(os.ReadFile("vector.json")), &v); err != nil {
		panic(err)
	}
	staticPrivate := unhex(v.Secrets.StaticPrivate)
	pqSeed := unhex(v.Secrets.PqSeed)
	eInitiator := unhex(v.Secrets.InitiatorEphemeral)
	eResponder := unhex(v.Secrets.ResponderEphemeral)
	e1 := must(mlkem.NewDecapsulationKey768(unhex(v.Secrets.KemEphemeralSeed)))
	message0, message1 := unhex(v.Message0), unhex(v.Message1)
	if len(message0) != 2384 || len(message1) != 1152 {
		panic("unexpected message length")
	}

	name := sum([]byte(protocolName))
	s := &state{ck: name, h: name}
	_, _, pqPublic := xwingKeys(pqSeed)
	s.mixHash([]byte(v.Prologue))
	s.mixHash(x25519Public(staticPrivate))
	s.mixHash(pqPublic)

	// -> e, es, skem, e1 (read as the responder)
	re := message0[:32]
	if !bytes.Equal(re, x25519Public(eInitiator)) {
		panic("message 0 does not carry the recorded ephemeral")
	}
	s.mixHash(re)
	s.mixKey(x25519(staticPrivate, re))
	s.mixKey(xwingDecapsulate(pqSeed, s.open(message0[32:32+1136])))
	if !bytes.Equal(s.open(message0[1168:1168+1200]), e1.EncapsulationKey().Bytes()) {
		panic("e1 is not the recorded one-time key")
	}
	if len(s.open(message0[2368:])) != 0 {
		panic("message 0 carries a payload")
	}

	// <- e, ee, ekem1 (read as the initiator)
	re = message1[:32]
	if !bytes.Equal(re, x25519Public(eResponder)) {
		panic("message 1 does not carry the recorded ephemeral")
	}
	s.mixHash(re)
	s.mixKey(x25519(eInitiator, re))
	s.mixKey(must(e1.Decapsulate(s.open(message1[32 : 32+1104]))))
	if len(s.open(message1[1136:])) != 0 {
		panic("message 1 carries a payload")
	}

	k1, k2 := hkdf2(s.ck, nil)
	out := must(json.MarshalIndent(map[string]string{
		"handshakeHash":    hex.EncodeToString(s.h),
		"initiatorSendKey": hex.EncodeToString(k1),
		"responderSendKey": hex.EncodeToString(k2),
		"message0Sha256":   hex.EncodeToString(sum(message0)),
		"message1Sha256":   hex.EncodeToString(sum(message1)),
	}, "", "  "))
	fmt.Println(string(out))
}
