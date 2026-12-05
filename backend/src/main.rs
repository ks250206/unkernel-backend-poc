mod api;
mod gateway;
mod replies;
mod timeline;

use laravel::Application;
use std::io;
use timeline::Timeline;

#[tokio::main(flavor = "current_thread")]
async fn main() -> io::Result<()> {
    let timeline = Timeline::open("/data/kodama/timeline.sqlite").map_err(io::Error::other)?;
    let worker = timeline.clone();
    let app = Application::configure()
        .with_services(move |services| {
            services.instance(timeline);
        })
        .with_routing(|routing, _| {
            routing.api(api::routes);
        })
        .create();

    tokio::spawn(replies::run(worker));
    app.serve("127.0.0.1:8787").await
}
