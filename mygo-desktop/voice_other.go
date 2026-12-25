//go:build !darwin

package main

func voicePermission() error                { return noVoice }
func pressVoiceKeys(string) (func(), error) { return nil, noVoice }
