<?php

namespace App;

class AgentSession
{
    private const FILE = '/run/kodama/session.json';

    public static function current(): ?array
    {
        $data = @file_get_contents(self::FILE);
        return $data === false ? null : json_decode($data, true, flags: JSON_THROW_ON_ERROR);
    }

    public static function status(): ?array
    {
        $session = self::current();
        return $session ? ['provider' => $session['provider'], 'mode' => $session['mode']] : null;
    }

    public static function connect(string $provider, string $mode, ?string $secret): void
    {
        abort_unless(is_executable("/opt/agents/$provider"), 409, '先に公式 CLI を読み込んでください。');
        if ($mode === 'subscription' && $provider === 'codex') {
            abort_unless(is_file('/run/kodama/home/.codex/auth.json'), 409, 'ChatGPT へのログインが必要です。');
        } else {
            abort_if(trim($secret ?? '') === '', 422, '認証情報を入力してください。');
        }
        $file = tempnam('/run/kodama', 'session-');
        try {
            if (file_put_contents($file, json_encode(compact('provider', 'mode', 'secret'), JSON_THROW_ON_ERROR)) === false
                || !rename($file, self::FILE)) {
                throw new \RuntimeException('接続設定を保存できませんでした。');
            }
        } finally {
            if (is_file($file)) { unlink($file); }
        }
    }

    public static function disconnect(): void
    {
        if (is_file(self::FILE)) { unlink(self::FILE); }
        $auth = '/run/kodama/home/.codex/auth.json';
        if (is_file($auth)) { unlink($auth); }
    }
}
