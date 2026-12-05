<?php

use App\AgentSession;
use App\Timeline;
use Symfony\Component\Process\Exception\ProcessTimedOutException;
use Symfony\Component\Process\Process;

require __DIR__.'/vendor/autoload.php';

$timeline = new Timeline;
while (true) {
    if (!$job = $timeline->claim()) {
        usleep(500_000);
        continue;
    }
    $session = AgentSession::current();
    if (!$session || $session['provider'] !== $job['provider']) {
        $timeline->finish($job, null, 'disconnected');
        continue;
    }
    $provider = $job['provider'];
    $env = [];
    if ($provider === 'claude') {
        $env[$session['mode'] === 'subscription' ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'ANTHROPIC_API_KEY'] = $session['secret'];
    } elseif ($session['mode'] !== 'subscription') {
        $env['CODEX_API_KEY'] = $session['secret'];
        $env['OPENAI_API_KEY'] = $session['secret'];
    }
    $pid = null;
    try {
        $prompt = $job['body'];
        if ($job['parent_id']) {
            $parent = $timeline->find($job['parent_id']);
            $prompt = "元の投稿:\n{$parent['body']}\n\nこのコメントに返信してください:\n{$job['body']}";
        }
        $process = new Process(
            ['setsid', '/usr/local/bin/kodama-reply', $provider, $session['mode']],
            '/run/kodama/work', $env, $prompt, 240
        );
        $process->start();
        $pid = $process->getPid();
        $process->wait();
        if ($process->isSuccessful()) {
            $timeline->finish($job, trim($process->getOutput()), null);
        } else {
            $timeline->finish($job, null, 'provider_failed');
        }
    } catch (ProcessTimedOutException) {
        if ($pid) { posix_kill(-$pid, 9); }
        $timeline->finish($job, null, 'timeout');
    } catch (Throwable) {
        $timeline->finish($job, null, 'provider_failed');
    }
}
