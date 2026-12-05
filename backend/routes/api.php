<?php

use App\AgentSession;
use App\Timeline;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

Route::pattern('id', '[1-9][0-9]*');

Route::get('/api/status', fn () => [
    'os' => 'Alpine '.trim(file_get_contents('/etc/alpine-release')),
    'arch' => php_uname('m'),
    'kernel' => php_uname('r'),
    'laravel' => app()->version(),
    'session' => AgentSession::status(),
]);

Route::put('/api/connection', function (Request $request, Timeline $timeline) {
    $data = $request->validate([
        'provider' => 'required|in:codex,claude',
        'mode' => 'required|in:direct,api,subscription',
        'secret' => 'nullable|string|max:8192',
    ]);
    AgentSession::connect($data['provider'], $data['mode'], $data['secret'] ?? null);
    $timeline->cancelPending();
    return AgentSession::status();
});
Route::delete('/api/connection', function (Timeline $timeline) {
    AgentSession::disconnect();
    $timeline->cancelPending();
    return response()->noContent();
});

Route::get('/api/messages', fn (Timeline $timeline) => $timeline->all());
Route::get('/api/messages/{id}', fn (int $id, Timeline $timeline) => $timeline->find($id));

Route::post('/api/messages', function (Request $request, Timeline $timeline) {
    $data = $request->validate([
        'client_id' => 'required|uuid',
        'parent_id' => 'nullable|integer|min:1',
        'body' => 'required|string|max:280',
    ]);
    return response()->json($timeline->create($data['client_id'], $data['parent_id'] ?? null, trim($data['body'])), 201);
});

Route::patch('/api/messages/{id}', function (int $id, Request $request, Timeline $timeline) {
    $data = $request->validate(['version' => 'required|integer|min:1', 'body' => 'required|string|max:280']);
    return $timeline->edit($id, $data['version'], trim($data['body']));
});
Route::delete('/api/messages/{id}', function (int $id, Timeline $timeline) {
    $timeline->delete($id);
    return response()->noContent();
});
Route::post('/api/messages/{id}/reply', fn (int $id, Timeline $timeline) => $timeline->enqueue($id));
